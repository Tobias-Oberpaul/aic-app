'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { CodexChatVoice, latestCompletedTurn } = require('./codex-chat-voice.cjs');
const { ChatVoice } = require('./voice.cjs');

test('Codex discovery recovers from missing executable and failed queue probe', async (t) => {
  let executable = null;
  let available = false;
  let attempts = 0;
  const chat = { id: 'target', name: 'Chat', updatedAt: 1 };
  const adapter = new CodexChatVoice({
    findExecutable: () => executable,
    probe: async () => { attempts++; return available; },
    listChats: () => [chat],
  });
  t.after(() => adapter.close());
  assert.equal(adapter.chat, null);
  executable = 'codex';
  await adapter.refresh();
  assert.equal(attempts, 0);
  adapter.nextProbeAt = 0;
  await adapter.refresh();
  assert.equal(attempts, 1);
  assert.equal(adapter.chat, null);
  available = true;
  adapter.nextProbeAt = 0;
  await adapter.refresh();
  assert.equal(attempts, 2);
  assert.deepEqual(adapter.chat, chat);
});

test('only completed turns with a final reply in the selected chat qualify', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-codex-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path.join(dir, 'thread_history_1.sqlite'));
  db.exec('CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, status TEXT, final_agent_item_id TEXT, completed_at INTEGER, rollout_ordinal INTEGER)');
  const insert = db.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('selected', 'old', 'completed', 'reply', 100, 1);
  insert.run('selected', 'new', 'completed', 'reply', 102, 2);
  insert.run('selected', 'incomplete', 'inProgress', 'reply', 103, 3);
  insert.run('selected', 'no-reply', 'completed', null, 104, 4);
  insert.run('other', 'other-turn', 'completed', 'reply', 105, 5);
  db.close();
  assert.deepEqual({ ...latestCompletedTurn('selected', 100, dir) }, { id: 'new', completedAt: 102 });
  assert.equal(latestCompletedTurn('selected', 102, dir), null);
});

test('selected Codex reply triggers one ESP notification, deferred during recording', () => {
  const chats = [{ id: 'selected', updatedAt: 10 }, { id: 'other', updatedAt: 5 }];
  const voice = new ChatVoice({ chats: [{
    agent: 'Codex', chats, completion: (id) => ({ id: id + '-turn' }),
  }], log: () => {} });
  const sent = [];
  const send = (packet) => sent.push(packet);
  voice.recording = {};
  voice.notifyCompletion(send);
  assert.deepEqual(sent, []);
  voice.recording = null;
  voice.notifyCompletion(send);
  voice.notifyCompletion(send);
  assert.deepEqual(sent, [{ t: 'status', s: 'done' }]);
});
