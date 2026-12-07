'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { CodexChatVoice, latestCompletedTurn, isLocalChatWorking } = require('./codex-chat-voice.cjs');
const { ChatVoice } = require('./voice.cjs');

test('Codex discovery recovers from missing executable and failed queue probe', async (t) => {
  let executable = null;
  let available = false;
  let attempts = 0;
  const chat = { id: 'target', name: 'Chat', updatedAt: 1 };
  const adapter = new CodexChatVoice({
    findExecutable: async () => executable,
    probe: async () => { attempts++; return available; },
    listChats: () => [chat],
  });
  t.after(() => adapter.close());
  await new Promise(setImmediate);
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
  db.exec('CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, status TEXT, final_agent_item_id TEXT, completed_at INTEGER, rollout_ordinal INTEGER, root_turn_id TEXT)');
  const insert = db.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?, NULL)');
  insert.run('selected', 'old', 'completed', 'reply', 100, 1);
  insert.run('selected', 'new', 'completed', 'reply', 102, 2);
  insert.run('selected', 'incomplete', 'inProgress', 'reply', 103, 3);
  insert.run('selected', 'no-reply', 'completed', null, 104, 4);
  insert.run('other', 'other-turn', 'completed', 'reply', 105, 5);
  insert.run('working', 'active-turn', 'inProgress', null, null, 6);
  db.exec("INSERT INTO thread_turns VALUES ('working', 'nested', 'completed', NULL, 106, 7, 'active-turn')");
  db.exec("INSERT INTO thread_turns VALUES ('working-new', 'root', 'inProgress', NULL, NULL, 7, 'root')");
  insert.run('selected', 'cancelled', 'interrupted', null, 108, 8);
  db.close();
  assert.deepEqual({ ...latestCompletedTurn('selected', 100, dir) }, { id: 'new', completedAt: 102 });
  assert.equal(latestCompletedTurn('selected', 102, dir), null);
  assert.equal(isLocalChatWorking('selected', dir), false);
  assert.equal(isLocalChatWorking('working', dir), true);
  assert.equal(isLocalChatWorking('working-new', dir), true);
  assert.equal(isLocalChatWorking('missing', dir), false);
});

test('selected Codex reply triggers one ESP notification, deferred during recording', () => {
  const chats = [{ id: 'selected', updatedAt: 10 }, { id: 'other', updatedAt: 5 }];
  const voice = new ChatVoice({ chats: [{
    agent: 'Codex', chats, completion: (id) => ({ id: id + '-turn' }),
  }], log: () => {} });
  const sent = [];
  const send = (packet) => sent.push(packet);
  voice.recording = {};
  voice.notifyAgentStatus(send);
  assert.deepEqual(sent, []);
  voice.recording = null;
  voice.notifyAgentStatus(send);
  voice.notifyAgentStatus(send);
  assert.deepEqual(sent, [{ t: 'status', s: 'done' }]);
});

test('only the selected working chat is shown and reconnect restores the indicator', () => {
  const chats = [{ id: 'one', updatedAt: 10 }, { id: 'two', updatedAt: 5 }];
  const voice = new ChatVoice({ chats: [{ agent: 'Codex', chats, isWorking: id => id === 'one' }],
    log: () => {} });
  const sent = [];
  const send = packet => sent.push(packet.s);
  voice.notifyAgentStatus(send);
  voice.notifyAgentStatus(send);
  voice.select('Codex:two');
  voice.notifyAgentStatus(send);
  voice.select('auto');
  voice.notifyAgentStatus(send);
  voice.reset();
  voice.notifyAgentStatus(send);
  assert.deepEqual(sent, ['working', 'idle', 'working', 'working']);
});
