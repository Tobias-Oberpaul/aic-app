import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';

const port = Number(process.env.AIC_CLAUDE_CHANNEL_PORT);
const token = process.env.AIC_CLAUDE_CHANNEL_TOKEN;
if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || token.length < 24) {
  throw new Error('Provide AIC_CLAUDE_CHANNEL_PORT and a random AIC_CLAUDE_CHANNEL_TOKEN of at least 24 characters.');
}

const id = process.env.AIC_CLAUDE_CHANNEL_SESSION_ID || randomUUID();
if (!/^[a-zA-Z0-9_-]{1,120}$/.test(id)) throw new Error('Invalid Companion channel session ID');
const chat = { id, name: process.env.AIC_CLAUDE_CHANNEL_NAME?.trim().slice(0, 96) || 'Claude Code ' + id.slice(-6) };
let initialized = false;
let ready = false;
const send = (payload, callback) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n', callback);

const server = createServer(async (req, res) => {
  const reply = (status, data = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  if (req.headers.authorization !== 'Bearer ' + token) return reply(401);
  if (!ready) return reply(503);
  if (req.method === 'GET' && req.url === '/chat') return reply(200, { agent: 'Claude Code', chat, chats: [chat] });
  if (req.method !== 'POST' || req.url !== '/prompt') return reply(404);

  let payload;
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) return reply(413);
    }
    payload = JSON.parse(body);
  } catch { return reply(400); }
  if (payload?.sessionId !== chat.id) return reply(409);
  if (typeof payload.text !== 'string' || !payload.text.trim()) return reply(400);

  const receipt = randomUUID();
  send({
    method: 'notifications/claude/channel',
    params: { content: payload.text, meta: { companion_request_id: receipt } },
  }, error => {
    if (error) reply(502);
    else reply(200, { sessionId: chat.id, receipt });
  });
});

const input = createInterface({ input: process.stdin });
input.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'notifications/initialized' && initialized && !ready) {
    ready = true;
    server.listen(port, '127.0.0.1');
    return;
  }
  if (message.id == null) return;
  switch (message.method) {
    case 'initialize':
      initialized = true;
      send({ id: message.id, result: {
        protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
        capabilities: { experimental: { 'claude/channel': {} } },
        serverInfo: { name: 'ai-companion', version: '0.1.0' },
        instructions: 'Messages from this channel are tasks spoken by the user into their AI Companion.',
      } });
      break;
    case 'ping':
      send({ id: message.id, result: {} });
      break;
    default:
      send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
  }
});
function stop() {
  ready = false;
  server.close();
  server.closeAllConnections();
  input.close();
  process.stdin.pause();
}
input.on('close', stop);
server.on('error', error => { process.stderr.write(error.message + '\n'); stop(); });
process.stdout.on('error', stop);
