'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { VoiceResources } = require('./voice-resources.cjs');
const fake = () => ({ closed: false, transcribing: 0, suspended: 0, resumed: 0,
  async suspend() { this.suspended++; }, async resume() { this.resumed++; } });

test('overlapping producers restore only after the final lease', async () => {
  const service = fake();
  const r = new VoiceResources({ services: () => [service, service], autoExpire: false });
  const a = await r.acquire(); const b = await r.acquire();
  assert.equal(service.suspended, 1);
  await r.release(a); assert.equal(service.resumed, 0);
  await r.release(b); assert.equal(service.resumed, 1);
  assert.equal(r.paused, false); r.close();
});

test('capture and active transcription cannot be interrupted', async () => {
  const service = fake(); service.transcribing = 1;
  const r = new VoiceResources({ services: () => [service], autoExpire: false });
  await assert.rejects(r.acquire(), /in progress/);
  assert.equal(service.suspended, 0); r.close();
});

test('an expired or killed producer restores speech; heartbeat extends a lease', async () => {
  let time = 0; const service = fake();
  const r = new VoiceResources({ services: () => [service], now: () => time, autoExpire: false });
  const lease = await r.acquire({ ttlMs: 10000 });
  time = 9000; await r.renew(lease);
  time = 11000; await r.expire(); assert.equal(service.resumed, 0);
  time = 20000; await r.expire(); assert.equal(service.resumed, 1);
  await assert.rejects(r.renew(lease), /no longer active/); r.close();
});

test('a failed pause rolls back services already paused', async () => {
  const a = fake(), b = fake(); b.suspend = async () => { throw new Error('stop failed'); };
  const r = new VoiceResources({ services: () => [a, b], autoExpire: false });
  await assert.rejects(r.acquire(), /stop failed/);
  assert.equal(a.resumed, 1); assert.equal(r.paused, false); r.close();
});

test('a restart or closed service is never resurrected', async () => {
  const service = fake();
  const r = new VoiceResources({ services: () => [service], autoExpire: false });
  const lease = await r.acquire(); service.closed = true;
  await r.release(lease); assert.equal(service.resumed, 0);
  await assert.rejects(r.release({ ...lease, instance: 'another-app' }), /no longer active/);
  r.close();
});

test('Whisper remains paused without falling back to whisper-cli', async () => {
  const { Whisper } = require('./voice.cjs');
  const w = new Whisper({ cli: 'unused', model: 'unused', log() {} });
  await w.suspend();
  await assert.rejects(w.transcribe(Buffer.alloc(2)), /paused/);
  assert.equal(w.startup, null);
  await w.resume(); assert.equal(w.startup, null);
  w.close();
});

test('Whisper waits for process exit before granting a pause and restarts only a previously started service', async () => {
  const { EventEmitter } = require('node:events');
  const { Whisper } = require('./voice.cjs');
  const w = new Whisper({ cli: 'unused', model: 'unused', log() {} });
  const server = new EventEmitter(); server.exitCode = null; server.signalCode = null;
  server.kill = () => { setImmediate(() => { server.exitCode = 0; server.emit('exit', 0); }); return true; };
  w.server = server; w.startup = Promise.resolve();
  let restarted = 0; w.prepare = async () => { restarted++; };
  await w.suspend(); assert.equal(server.exitCode, 0); assert.equal(w.paused, true);
  await w.resume(); assert.equal(restarted, 1); assert.equal(w.paused, false);
  w.close();
});

test('HTTP handoff rejects browser origins and exposes pause and restoration', async t => {
  const http = require('node:http');
  const { makeHandler } = require('./bridge.cjs');
  const service = fake();
  const dev = { voice: { agent: { whisper: service } }, log() {} };
  const server = http.createServer(makeHandler(dev));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { dev.voiceResources.close(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/v1/voice/gpu`;
  const call = (action, body, origin) => fetch(base + '/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body),
  });
  assert.equal((await call('acquire', {}, 'https://example.com')).status, 403);
  assert.equal(service.suspended, 0);
  const acquired = await call('acquire', { reason: 'test' });
  assert.equal(acquired.status, 200);
  const lease = await acquired.json();
  assert.equal((await (await fetch(base)).json()).paused, true);
  assert.equal((await call('renew', lease)).status, 200);
  assert.equal((await call('release', lease)).status, 200);
  assert.equal(service.resumed, 1);
  assert.equal((await call('release', lease)).status, 409);
});
