'use strict';
// HTTP client for the bridge API on 127.0.0.1 (built-in or the Python bridge).
// Runs in the main process, so the renderer never talks to the network itself.
const http = require('node:http');

const HOST = '127.0.0.1';
const PORT = 8765;

function call(method, path, body, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: HOST, port: PORT, method, path,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
    }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(parts).toString('utf8') || 'null'); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const get = (path, timeoutMs) => call('GET', path, undefined, timeoutMs);
const post = (path, body = {}, timeoutMs) => call('POST', path, body, timeoutMs);

// null if no bridge answers
async function health(timeoutMs = 2500) {
  try {
    const r = await get('/v1/health', timeoutMs);
    return r.status === 200 && r.json ? r.json : null;
  } catch { return null; }
}

module.exports = { get, post, health, PORT };
