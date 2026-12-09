'use strict';
// Voice target for the Kiro IDE. Every Kiro window with the AI Companion Voice extension
// publishes a loopback endpoint file (see tools/companion/kiro-voice-extension). This adapter
// lists those windows as chats, newest activity first, and posts the transcript to the pinned
// window. Kiro then submits it in the current chat session.
const fs = require('node:fs');
const path = require('node:path');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const token = /^[a-f0-9]{64}$/;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function readWindows(dir, { isAlive = alive, now = Date.now } = {}) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const windows = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    let entry;
    try { entry = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (entry?.version !== 1 || !uuid.test(entry.id) || name !== entry.id + '.json'
        || !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535
        || !token.test(entry.token) || !Number.isInteger(entry.pid)) continue;
    if (!isAlive(entry.pid)) {
      // Kiro window closed without cleaning up (crash, force quit).
      try { fs.rmSync(file, { force: true }); } catch {}
      continue;
    }
    windows.push({
      id: entry.id, port: entry.port, token: entry.token,
      name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 96) : 'Kiro',
      updatedAt: entry.focused ? now() : Number(entry.activeAt) || 0,
    });
  }
  return windows.sort((a, b) => b.updatedAt - a.updatedAt);
}

class KiroIdeChatVoice {
  constructor({ dir, read = readWindows, request = fetch }) {
    this.agent = 'Kiro';
    this.handoffOnly = true;        // Kiro accepted the prompt; the reply follows in the IDE.
    this.closed = false;
    this.dir = dir;
    this.read = read;
    this.request = request;
    this.windows = new Map();
    this.chats = [];
    this.chat = null;
    this.timer = setInterval(() => this.refresh(), 1500);
    this.refresh();
  }

  refresh() {
    if (this.closed) return;
    const windows = this.read(this.dir);
    this.windows = new Map(windows.map(w => [w.id, w]));
    this.chats = windows.map(({ id, name, updatedAt }) => ({ id, name, updatedAt }));
    this.chat = this.chats[0] ?? null;
  }

  // ChatVoice calls this on each capture offer, so the newest window is pinned.
  refreshRecordingTarget() { this.refresh(); }

  async submitPrompt(id, text) {
    const target = this.windows.get(id) ?? this.read(this.dir).find(w => w.id === id);
    if (this.closed || !target) throw new Error('The selected Kiro window is no longer open');
    const response = await this.request(`http://127.0.0.1:${target.port}/prompt`, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + target.token, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: id, text }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Kiro did not accept the prompt (HTTP ' + response.status + ')');
    const result = await response.json();
    return result?.sessionId === id && Boolean(result.receipt);
  }

  close() {
    clearInterval(this.timer);
    this.closed = true;
    this.chat = null;
    this.chats = [];
  }
}

module.exports = { KiroIdeChatVoice, readWindows };
