'use strict';
// AI Companion Voice: receives a transcribed push-to-talk prompt from the AI Companion app
// and submits it to the current Kiro chat session through Kiro's own chat command. The
// message then appears in the chat history like a typed one, and the chat continues as usual.
//
// Each Kiro window runs one loopback server on a random port with a random token. It
// publishes both in a private file in the app's data folder, so only local processes of the
// same user can reach it. Tool approvals are unaffected: Kiro still asks through its hooks.
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const MAX_BODY = 64 * 1024;
const MAX_PROMPT = 8000;
const SUBMIT_DELAY_MS = 250;   // one chat render after the text is in

function endpointDir() {
  const home = os.homedir();
  const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : process.platform === 'win32' ? (process.env.APPDATA || path.join(home, 'AppData', 'Roaming'))
      : (process.env.XDG_CONFIG_HOME || path.join(home, '.config'));
  return path.join(base, 'AI Companion', 'kiro-windows');
}

function windowName() {
  const name = vscode.workspace.name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'Kiro';
}

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

let server = null;
let file = null;

function activate(context) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const state = { focused: vscode.window.state.focused, activeAt: Date.now() };
  const dir = endpointDir();
  file = path.join(dir, id + '.json');
  let port = 0;

  const publish = () => {
    if (!port) return;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        version: 1, id, pid: process.pid, port, token, name: windowName(),
        focused: state.focused, activeAt: state.activeAt,
      }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* The app then simply shows no Kiro target for this window. */ }
  };

  const reply = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  server = http.createServer((req, res) => {
    // Loopback only, exact Host (no DNS rebinding), bearer token for every route.
    if (req.headers.host !== '127.0.0.1:' + port) return reply(res, 421, { error: 'host' });
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), token)) return reply(res, 401, { error: 'auth' });
    if (req.method === 'GET' && req.url === '/chat') {
      return reply(res, 200, { agent: 'Kiro', chats: [{ id, name: windowName(), updatedAt: state.focused ? Date.now() : state.activeAt }] });
    }
    if (req.method !== 'POST' || req.url !== '/prompt') return reply(res, 404, { error: 'route' });
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return reply(res, 415, { error: 'type' });
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reply(res, 413, { error: 'size' }); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(res, 400, { error: 'json' }); }
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (body?.sessionId !== id || !text || text.length > MAX_PROMPT) return reply(res, 400, { error: 'prompt' });
      try {
        // Kiro's chat command: current session (a new one if none is open).
        // An empty reference keeps Kiro from attaching the editor selection as Cmd+L would.
        // A draft already in the input is kept; the prompt is appended and sent with it.
        await vscode.commands.executeCommand('kiroAgent.focusChatInput',
          { prompt: text, reference: '', ensureSession: true });
        // Submit separately: in an open session the chat checks "input empty" from its last
        // render, so a submit in the same call as the text is dropped (Kiro 1.5.49).
        await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS));
        await vscode.commands.executeCommand('kiroAgent.focusChatInput',
          { reference: '', submit: true, ensureSession: true });
        reply(res, 200, { sessionId: id, receipt: crypto.randomUUID() });
      } catch {
        reply(res, 502, { error: 'kiro' });
      }
    });
  });
  server.on('error', () => {});
  server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
    publish();
  });

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((s) => {
      if (s.focused === state.focused) return;
      state.focused = s.focused;
      state.activeAt = Date.now();
      publish();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(publish),
    { dispose: deactivate },
  );
}

function deactivate() {
  if (file) { try { fs.rmSync(file, { force: true }); } catch {} }
  file = null;
  server?.close();
  server = null;
}

module.exports = { activate, deactivate };
