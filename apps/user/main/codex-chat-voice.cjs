'use strict';

const { execFile } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');

const run = promisify(execFile);
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const runOptions = { windowsHide: true, timeout: 10000, maxBuffer: 128 * 1024 };
const PROBE_INTERVAL_MS = 15_000;

const localHome = () => process.env.CODEX_HOME || path.join(homedir(), '.codex');

function openHistory(codexHome) {
  const files = readdirSync(codexHome);
  const latestDatabase = (prefix) => files
    .filter((name) => new RegExp('^' + prefix + '_[0-9]+[.]sqlite$').test(name))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  const history = latestDatabase('thread_history');
  if (!history) return null;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(codexHome, history), { readOnly: true, timeout: 50 });
  return { db, state: latestDatabase('state') };
}

function listLocalDesktopChats(codexHome = localHome()) {
  const history = openHistory(codexHome);
  if (!history) return [];
  const { db, state } = history;
  try {
    if (!state) return [];
    db.exec('PRAGMA query_only = ON');
    const stateUrl = pathToFileURL(path.resolve(codexHome, state));
    stateUrl.searchParams.set('mode', 'ro');
    db.prepare('ATTACH DATABASE ? AS codex_state').run(stateUrl.href);
    const rows = db.prepare(`
      SELECT t.id, COALESCE(NULLIF(TRIM(t.name), ''), NULLIF(TRIM(t.title), '')) AS name, (
        SELECT MAX(i.created_at_ms) FROM thread_items i
        WHERE i.thread_id = t.id AND i.item_type = 'userMessage'
      ) AS last_message_at
      FROM codex_state.threads t
      WHERE t.archived = 0 AND t.thread_source = 'user' AND t.originator = 'Codex Desktop'
      ORDER BY last_message_at DESC, t.id
    `).all();
    return rows.filter(row => row.last_message_at && sessionId.test(row.id))
      .map(row => ({ id: row.id, name: row.name?.slice(0, 96) || 'Codex ' + row.id.slice(-6), updatedAt: row.last_message_at }));
  } finally {
    db.close();
  }
}

function latestCompletedTurn(chatId, since, codexHome = localHome()) {
  const history = openHistory(codexHome);
  if (!history) throw new Error('Codex history unavailable');
  const { db } = history;
  try {
    return db.prepare(`
      SELECT turn_id AS id, completed_at AS completedAt
      FROM thread_turns
      WHERE thread_id = ? AND status = 'completed' AND final_agent_item_id IS NOT NULL AND completed_at > ?
      ORDER BY completed_at DESC, rollout_ordinal DESC LIMIT 1
    `).get(chatId, since) ?? null;
  } finally {
    db.close();
  }
}

function isLocalChatWorking(chatId, codexHome = localHome()) {
  const history = openHistory(codexHome);
  if (!history) return false;
  const { db } = history;
  try {
    const turn = db.prepare(`
      SELECT status, completed_at AS completedAt FROM thread_turns
      WHERE thread_id = ? AND (root_turn_id IS NULL OR root_turn_id = turn_id)
      ORDER BY rollout_ordinal DESC LIMIT 1
    `).get(chatId);
    return turn?.status === 'inProgress' && turn.completedAt == null;
  } finally {
    db.close();
  }
}

async function probeQueue(executable) {
  const { stdout } = await run(executable, ['queue', '--help'], runOptions);
  return stdout.includes('--thread') && stdout.includes('--message');
}

function localEndpoint(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

async function withServer(endpoint, use) {
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let nextId = 0;
  let rejectSession;
  const ended = new Promise((_, reject) => { rejectSession = reject; });
  const fail = () => rejectSession(new Error('Codex chat server disconnected'));
  socket.addEventListener('error', fail);
  socket.addEventListener('close', fail);
  socket.addEventListener('message', ({ data }) => {
    let reply;
    try { reply = JSON.parse(data); } catch { return; }
    if (reply.method) return;
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.error) waiter.reject(new Error(waiter.method + ' was rejected by Codex'));
    else waiter.resolve(reply.result);
  });
  const timeout = setTimeout(() => rejectSession(new Error('Codex chat server did not confirm the request')), 8000);
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { method, resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    return await Promise.race([ended, (async () => {
      await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
      await request('initialize', { clientInfo: { name: 'ai-companion', version: '0.1.0' } });
      socket.send(JSON.stringify({ method: 'initialized' }));
      return use(request);
    })()]);
  } finally {
    clearTimeout(timeout);
    socket.close();
  }
}

class CodexChatVoice {
  constructor({ endpoint, findExecutable, log = () => {}, probe = probeQueue, listChats = listLocalDesktopChats }) {
    this.agent = "Codex";
    this.closed = false;
    this.endpoint = endpoint;
    this.findExecutable = findExecutable;
    this.log = log;
    this.probeQueue = probe;
    this.listChats = listChats;
    this.executable = null;
    this.handoffOnly = true;
    this.nextProbeAt = 0;
    this.queueDiagnostic = null;
    this.completionAvailable = false;
    this.queueReady = false;
    this.chat = null;
    this.chats = [];
    this.detectedId = null;
    this.refreshing = false;
    this.timer = setInterval(() => this.refresh(), 1500);
    this.refresh();
  }

  noteChat(id) {
    if (!this.endpoint || this.detectedId === id) return;
    this.detectedId = id;
    this.chat = null;
    this.refresh();
  }

  async refresh() {
    if (this.closed || this.refreshing || (this.endpoint && !this.detectedId)) return;
    if (!this.endpoint && performance.now() < this.nextProbeAt) {
      this.refreshRecordingTarget();
      return;
    }
    const id = this.detectedId;
    this.refreshing = true;
    try {
      const chat = this.endpoint ? await withServer(this.endpoint, async request => {
        const { data: loaded } = await request('thread/loaded/list');
        if (!loaded.includes(id)) return null;
        const { thread } = await request('thread/read', { threadId: id });
        return thread?.id === id ? { id, name: thread.name || 'Codex' } : null;
      }) : await this.initQueue();
      if (!this.closed && this.detectedId === id) this.chat = chat;
    } catch {
      this.chat = null;
    } finally {
      this.refreshing = false;
      if (this.detectedId !== id) this.refresh();
    }
  }

  refreshRecordingTarget() {
    if (this.closed || this.endpoint || !this.queueReady) return;
    try {
      this.chats = this.listChats();
      this.chat = this.chats[0] ?? null;
    } catch {
      this.chats = [];
      this.chat = null;
    }
  }

  async initQueue() {
    this.nextProbeAt = performance.now() + PROBE_INTERVAL_MS;
    this.executable = await this.findExecutable();
    this.queueReady = Boolean(this.executable && await this.probeQueue(this.executable).catch(() => false));
    const diagnostic = !this.executable ? 'CLI unavailable' : this.queueReady ? 'queue ready' : 'queue check failed';
    if (diagnostic !== this.queueDiagnostic) {
      this.queueDiagnostic = diagnostic;
      this.log(`Codex: ${diagnostic}`);
    }
    if (!this.queueReady) { this.chats = []; this.completionAvailable = false; return null; }
    this.refreshRecordingTarget();
    return this.chat;
  }

  completion(chatId, since) {
    if (this.endpoint || !this.queueReady) return null;
    try {
      const completed = latestCompletedTurn(chatId, since);
      this.completionAvailable = true;
      return completed;
    } catch {
      if (this.completionAvailable) this.log('Codex: completion check unavailable');
      this.completionAvailable = false;
      return null;
    }
  }

  isWorking(chatId) {
    if (this.endpoint || !this.queueReady) return false;
    try {
      return isLocalChatWorking(chatId);
    } catch {
      return false;
    }
  }

  async submitPrompt(threadId, text) {
    if (!this.endpoint) {
      if (!sessionId.test(threadId) || !this.queueReady || !this.executable || this.closed) return false;
      try {
        await run(this.executable, ['queue', '--thread', threadId, '--message=' + text], runOptions);
        return true;
      } catch {
        // Child-process errors can include the full command, including the transcript.
        throw new Error('Codex did not confirm the queued prompt');
      }
    }
    return withServer(this.endpoint, async request => {
      const { data: loaded } = await request('thread/loaded/list');
      if (this.closed || !loaded.includes(threadId)) throw new Error('The selected Codex chat is no longer connected');
      const response = await request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      return Boolean(response?.turn?.id);
    });
  }

  close() {
    clearInterval(this.timer);
    this.chat = null;
    this.closed = true;
  }
}

module.exports = { CodexChatVoice, localEndpoint, listLocalDesktopChats, latestCompletedTurn, isLocalChatWorking };
