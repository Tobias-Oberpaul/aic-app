'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { KiroIdeChatVoice, readWindows } = require('./kiro-ide-chat-voice.cjs');

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'a'.repeat(64);

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-kiro-ide-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (dir, entry) => fs.writeFileSync(path.join(dir, entry.id + '.json'), JSON.stringify(entry));
const entry = (id, extra) => ({ version: 1, id, pid: process.pid, port: 4000, token: TOKEN, name: 'proj', focused: false, activeAt: 1, ...extra });

test('lists live Kiro windows, focused first, and drops stale or malformed files', (t) => {
  const dir = tempDir(t);
  write(dir, entry(ID_A, { name: 'older', activeAt: 500 }));
  write(dir, entry(ID_B, { name: 'focused', focused: true, activeAt: 100 }));
  write(dir, entry('33333333-3333-4333-8333-333333333333', { pid: 999999 }));
  write(dir, entry('44444444-4444-4444-8444-444444444444', { token: 'short' }));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  const windows = readWindows(dir, { isAlive: pid => pid === process.pid, now: () => 9000 });
  assert.deepEqual(windows.map(w => [w.name, w.updatedAt]), [['focused', 9000], ['older', 500]]);
  assert.equal(fs.existsSync(path.join(dir, '33333333-3333-4333-8333-333333333333.json')), false);
});

test('submits the transcript to the pinned window with its token', async (t) => {
  const dir = tempDir(t);
  write(dir, entry(ID_A, { port: 4321 }));
  const calls = [];
  const adapter = new KiroIdeChatVoice({ dir, request: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ sessionId: ID_A, receipt: 'r' }) };
  } });
  t.after(() => adapter.close());
  assert.equal(adapter.chat.id, ID_A);
  assert.equal(await adapter.submitPrompt(ID_A, 'Hallo Kiro'), true);
  assert.equal(calls[0].url, 'http://127.0.0.1:4321/prompt');
  assert.equal(calls[0].options.headers.authorization, 'Bearer ' + TOKEN);
  assert.deepEqual(JSON.parse(calls[0].options.body), { sessionId: ID_A, text: 'Hallo Kiro' });
  await assert.rejects(adapter.submitPrompt(ID_B, 'x'), /no longer open/);
});

// The extension itself, with a stand-in for the vscode module and a real loopback server.
test('extension publishes its endpoint and forwards prompts to the Kiro chat command', async (t) => {
  const home = tempDir(t);
  const commands = [];
  const vscode = {
    window: { state: { focused: true }, onDidChangeWindowState: () => ({ dispose() {} }) },
    workspace: { name: 'demo', onDidChangeWorkspaceFolders: () => ({ dispose() {} }) },
    commands: { executeCommand: async (...args) => { commands.push(args); } },
  };
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
  const homedir = os.homedir;
  os.homedir = () => home;
  const appData = process.env.APPDATA;
  process.env.APPDATA = home;
  t.after(() => {
    Module._load = load; os.homedir = homedir;
    if (appData === undefined) delete process.env.APPDATA; else process.env.APPDATA = appData;
  });
  const file = require.resolve('../../../tools/companion/kiro-voice-extension/extension.js');
  delete require.cache[file];
  const extension = require(file);
  const context = { subscriptions: [] };
  extension.activate(context);
  t.after(() => extension.deactivate());
  const dir = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/AI Companion/kiro-windows')
    : process.platform === 'win32' ? path.join(home, 'AI Companion/kiro-windows') : path.join(home, '.config/AI Companion/kiro-windows');
  let windows = [];
  for (let i = 0; i < 50 && !windows.length; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    windows = readWindows(dir);
  }
  assert.equal(windows.length, 1);
  assert.equal(windows[0].name, 'demo');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, windows[0].id + '.json')).mode & 0o777, 0o600);
  const url = `http://127.0.0.1:${windows[0].port}/prompt`;
  const post = (headers, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post({ authorization: 'Bearer ' + 'b'.repeat(64) }, { sessionId: windows[0].id, text: 'x' })).status, 401);
  assert.equal((await post({ authorization: 'Bearer ' + windows[0].token }, { sessionId: ID_B, text: 'x' })).status, 400);
  const adapter = new KiroIdeChatVoice({ dir });
  t.after(() => adapter.close());
  assert.equal(await adapter.submitPrompt(windows[0].id, '  Mach weiter  '), true);
  assert.deepEqual(commands, [
    ['kiroAgent.focusChatInput', { prompt: 'Mach weiter', reference: '', ensureSession: true }],
    ['kiroAgent.focusChatInput', { reference: '', submit: true, ensureSession: true }],
  ]);
  extension.deactivate();
  assert.equal(readWindows(dir).length, 0);
});
