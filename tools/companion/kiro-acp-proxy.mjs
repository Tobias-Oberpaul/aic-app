import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const [executable, ...args] = process.argv.slice(2);
const port = Number(process.env.AIC_KIRO_ACP_PORT);
const token = process.env.AIC_KIRO_ACP_TOKEN;
if (!executable || !Number.isInteger(port) || port < 1 || port > 65535 || !token || token.length < 24) {
  throw new Error('Provide the Kiro CLI path, AIC_KIRO_ACP_PORT and a random AIC_KIRO_ACP_TOKEN (at least 24 characters).');
}

const child = spawn(executable, ['acp', ...args], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const requests = new Set();
const active = new Map();
const chats = new Map();
let delivery = null;
let stopped = false;
const send = payload => child.stdin.write(JSON.stringify(payload) + '\n');

function finish(status, data = {}) {
  const request = delivery;
  if (!request) return;
  delivery = null;
  clearTimeout(request.timer);
  request.reply(status, data);
}

const server = createServer(async (req, res) => {
  const reply = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  if (req.headers.authorization !== 'Bearer ' + token) return reply(401, {});
  if (req.method === 'GET' && req.url === '/chat') {
    const choices = [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return reply(200, { agent: 'Kiro', chat: choices[0] ?? null, chats: choices });
  }
  if (req.method !== 'POST' || req.url !== '/prompt') return reply(404, {});

  let payload;
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) return reply(413, {});
    }
    payload = JSON.parse(body);
  } catch { return reply(400, {}); }
  const target = chats.get(payload?.sessionId);
  if (!target || delivery || active.size) return reply(409, {});
  if (typeof payload.text !== 'string' || !payload.text.trim()) return reply(400, {});

  const id = 'aic-' + randomUUID();
  delivery = { id, sessionId: target.id, reply, timer: setTimeout(() => {
    // Keep the session busy until Kiro replies, even when the caller has timed out.
    reply(504, {});
    delivery.reply = () => {};
  }, 85000) };
  send({ jsonrpc: '2.0', id, method: 'session/prompt',
    params: { sessionId: target.id, prompt: [{ type: 'text', text: payload.text }] } });
});

const editor = createInterface({ input: process.stdin });
const agent = createInterface({ input: child.stdout });

editor.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { child.stdin.write(line + '\n'); return; }
  if (message.method === 'session/prompt' && delivery) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id,
      error: { code: -32000, message: 'A Companion voice prompt is still running.' } }) + '\n');
    return;
  }
  if (message.method === 'session/close') chats.delete(message.params?.sessionId);
  if (typeof message.method === 'string' && message.id != null) requests.add(message.id);
  if (message.method === 'session/prompt' && typeof message.params?.sessionId === 'string') {
    active.set(message.id, { id: message.params.sessionId, updatedAt: Date.now() });
  }
  child.stdin.write(line + '\n');
});

agent.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { process.stdout.write(line + '\n'); return; }
  if (!message.method && delivery && message.id === delivery.id) {
    if (message.result?.stopReason === 'end_turn') finish(200, { sessionId: delivery.sessionId, receipt: message.id });
    else finish(502);
    return;
  }
  if (!message.method && requests.delete(message.id)) {
    const chat = active.get(message.id);
    active.delete(message.id);
    if (chat && !message.error) {
      const current = chats.get(chat.id);
      if (!current || current.updatedAt <= chat.updatedAt) {
        chats.set(chat.id, { ...chat, name: current?.name || 'Kiro ' + chat.id.slice(-6) });
      }
    }
  }
  process.stdout.write(line + '\n');
});

function stop() {
  if (stopped) return;
  stopped = true;
  chats.clear();
  finish(503);
  server.close();
  editor.close();
  process.stdin.pause();
  child.kill();
}
server.on('error', error => { process.stderr.write(error.message + '\n'); stop(); });
child.stdin.on('error', stop);
child.on('error', error => { process.stderr.write(error.message + '\n'); stop(); });
child.on('exit', stop);
editor.on('close', stop);
server.listen(port, '127.0.0.1');
