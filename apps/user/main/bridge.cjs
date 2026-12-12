'use strict';
// Built-in bridge: the Node counterpart of tools/companion/bridge.py.
// Same @AIC line protocol (firmware/main/agent_link.h) and the same HTTP API on
// 127.0.0.1, so tools/companion/hook.py works unchanged against either bridge.
// Transports: Bluetooth LE and USB (transports.cjs); voice: voice.cjs.
//
// No authentication, like the Python bridge: any local process may ask for an
// approval, but in ASK mode only a person on the device can grant it.
const http = require('node:http');
const { VoiceResources } = require('./voice-resources.cjs');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const transports = require('./transports.cjs');
const fs = require('node:fs/promises');
const { FirmwareUpdate } = require('./firmware-update.cjs');
const { decodeImaLine } = require('./adpcm.cjs');
const os = require('node:os');
// Shown in the other computers' apps: the name the user gave the computer (macOS
// "Computer Name", otherwise the host name), printable ASCII, at most 24 characters.
let ownName = null;
const computerName = () => {
  if (ownName === null) {
    let name = '';
    if (process.platform === 'darwin') {
      try { name = require('node:child_process').execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim(); } catch { /* host name below */ }
    }
    if (!name) name = os.hostname().replace(/\.local$/i, '');
    ownName = name.normalize('NFKD').replace(/[^ -~]/g, '').trim().slice(0, 24);
  }
  return ownName;
};

const PREFIX = '@AIC ';
const VERIFY_TRIES = 4;                // x 2 s ping after opening (boot takes ~2 s)
const IGNORE_MS = 60_000;
const MAX_BODY = 64 * 1024;
const MAX_TIMEOUT_S = 600;
// df_command_from_name in dotface.c
const COMMANDS = new Set(['sing', 'volume_up', 'volume_down', 'mute', 'unmute', 'mute_toggle', 'brighter', 'darker']);

// JSON with only ASCII characters (the device parses bytes, like ensure_ascii in Python).
const asciiJson = (obj) => JSON.stringify(obj).replace(/[\u007f-\uffff]/g,
  (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

class Device extends EventEmitter {
  // transport: 'auto' (USB first, then Bluetooth), 'usb' or 'ble'.
  // voice: { commands, agent } handlers for voice_* lines (voice.cjs), both optional.
  constructor(log, { transport = 'auto', bluetoothAddress = null, voice = {} } = {}) {
    super();
    this.log = log;
    this.transport = transport;
    this.bluetoothAddress = bluetoothAddress;
    this.voice = voice;
    this.stream = null;                // open transport stream
    this.path = null;                  // "/dev/cu..." or "BLE:..."
    this.paused = false;
    this.voiceSelectionPacket = null;
    this.voiceSelectionSentAt = 0;
    this.opening = false;
    this.bleNote = null;               // last Bluetooth problem (logged once)
    this.buf = Buffer.alloc(0);
    this.waiters = new Map();          // request id -> resolve
    this.pongs = [];                   // resolvers waiting for the next pong
    this.lastPongAt = -Infinity;
    this.nextId = crypto.randomInt(1, 2 ** 30);
    this.info = { mode: null, pending: 0, fw: null, proto: null, board: null };
    this.settings = null;              // latest "settings" report
    this.rev = 0;
    this.revWaiters = new Set();
    this.ignored = new Map();          // serial path -> time until it is skipped
    this.update = new FirmwareUpdate(this, log);   // firmware without a cable
    this.timer = setInterval(() => this.tick(), 1000);
  }

  connected() { return this.stream !== null; }

  async tick() {
    if (this.paused || this.opening) return;
    if (this.stream) {
      if (this.lastPongAt !== -Infinity && !this.update.busy()) {
        try { this.voice.agent?.notifyAgentStatus((message) => this.send(message)); }
        catch (e) { this.log(`agent status: ${e.message}`); }
      }
      if (this.transport === 'auto' && this.path?.startsWith('BLE:') && !this.busyForHandoff()) {
        this.opening = true;
        try { await this.preferUsb(); } catch (e) { this.log(`USB discovery: ${e.message}`); }
        finally { this.opening = false; }
      }
      return;
    }
    this.opening = true;
    try { await this.open(); } catch (e) { this.log(`open failed: ${e.message}`); }
    finally { this.opening = false; }
  }

  async open() {
    let stream = this.transport !== 'ble' ? await this.openUsb() : null;
    if (!stream && !this.paused && this.transport !== 'usb') {
      try {
        const r = await transports.openBluetooth(this.bluetoothAddress, this.log);
        if (r && r.error) {
          if (this.bleNote !== r.error) {
            this.bleNote = r.error;
            this.log(r.error);
          }
        } else {
          stream = r;
        }
      } catch (e) {
        this.log(`Bluetooth: ${e.message}`);
      }
    }
    if (!stream) return;
    if (this.paused) { stream.close(); return; }
    this.attach(stream);
  }

  attach(stream) {
    this.stream = stream;
    this.path = stream.port;
    this.buf = Buffer.alloc(0);
    stream.on('data', (chunk) => { if (this.stream === stream) this.onData(chunk); });
    stream.on('close', () => {
      if (this.stream !== stream) return;
      this.log('device disconnected');
      this.close();
      setImmediate(() => this.tick());
    });
    stream.on('error', (e) => this.log(`connection error: ${e.message}`));
    this.log(`opened ${stream.port}, waiting for the companion`);
    this.verify(stream);
  }

  async openUsb() {
    const now = Date.now();
    for (const [p, t] of this.ignored) if (t <= now) this.ignored.delete(p);
    let path;
    try {
      path = await transports.findSerial(this.ignored);
      return path ? await transports.openSerial(path) : null;
    }
    catch (e) {
      if (path) this.ignored.set(path, Date.now() + IGNORE_MS);
      this.log(`USB: ${e.message}`);
      return null;
    }
  }

  busyForHandoff() {
    return this.update.busy() || this.waiters.size > 0 || this.info.pending > 0 ||
      this.voice.commands?.session != null || this.voice.commands?.processing ||
      this.voice.agent?.recording || this.voice.agent?.busy;
  }

  async preferUsb() {
    const previous = this.stream;
    const candidate = await this.openUsb();
    if (!candidate) return;
    if (this.paused || this.stream !== previous || this.busyForHandoff()) { candidate.close(); return; }
    // Keep Bluetooth usable until the candidate answers the Companion protocol.
    this.usbCandidate = candidate;
    const verified = await new Promise(resolve => {
      let buffer = '', settled = false;
      const finish = ok => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        candidate.removeListener('data', data); candidate.removeListener('close', closed);
        candidate.removeListener('error', closed); resolve(ok);
      };
      const data = chunk => {
        buffer += chunk.toString('utf8');
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
          const at = line.indexOf(PREFIX);
          if (at >= 0) try { if (JSON.parse(line.slice(at + PREFIX.length)).t === 'pong') finish(true); } catch {}
        }
        if (buffer.length > 8192) buffer = '';
      };
      const closed = () => finish(false);
      const timer = setTimeout(closed, 2000);
      candidate.on('data', data); candidate.once('close', closed); candidate.once('error', closed);
      try { candidate.write(Buffer.from(PREFIX + '{"t":"ping"}\n')); } catch { closed(); }
    });
    this.usbCandidate = null;
    if (!verified || this.paused || this.stream !== previous || this.busyForHandoff()) {
      if (!verified) this.ignored.set(candidate.port, Date.now() + IGNORE_MS);
      candidate.close(); return;
    }
    this.log('USB companion verified; switching from Bluetooth');
    this.close(); this.attach(candidate);
  }

  // Plugged in: the board may still be booting. Ping a few times; a port that
  // never answers is not a companion and gets released.
  async verify(stream) {
    for (let i = 0; i < VERIFY_TRIES; i++) {
      if (this.stream !== stream) return;
      if (await this.ping(2000)) {
        if (this.stream !== stream) return;
        this.log(`companion connected on ${stream.port} (fw ${this.info.fw}, mode ${this.info.mode})`);
        try {
          this.send({ t: 'hello', name: computerName() });
          if ((this.info.proto ?? 1) >= 2) this.send({ t: 'get' });
        } catch { /* gone again */ }
        this.emit('change');
        return;
      }
    }
    if (this.stream === stream) {
      this.log(`no companion answering on ${stream.port}, ignoring it for ${IGNORE_MS / 1000} s`);
      if (!stream.port.startsWith('BLE:')) this.ignored.set(stream.port, Date.now() + IGNORE_MS);
      this.close();
    }
  }

  close() {
    this.usbCandidate?.close();
    const stream = this.stream;
    this.stream = null;
    this.lastPongAt = -Infinity;
    this.pongs.splice(0).forEach((resolve) => resolve(false));
    this.voiceSelectionPacket = null;
    stream?.close();
    this.setSettings(null);
    this.voice.commands?.reset();
    this.voice.agent?.reset();
    for (const resolve of this.waiters.values()) resolve({ d: 'none', by: 'disconnected' });
    this.waiters.clear();
    this.emit('change');
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    let nl;
    while ((nl = this.buf.indexOf(0x0a)) >= 0) {
      const line = this.buf.subarray(0, nl).toString('utf8').replace(/\r$/, '');
      this.buf = this.buf.subarray(nl + 1);
      this.handle(line);
    }
    if (this.buf.length > 8192) this.buf = Buffer.alloc(0);
  }

  handle(line) {
    const idx = line.indexOf(PREFIX);
    if (idx < 0) { if (line) this.emit('log', `[dev] ${line}`); return; }
    let msg;
    try { msg = JSON.parse(line.slice(idx + PREFIX.length)); } catch {
      // a dropped USB chunk may leave a partial line right before the next frame
      const tail = line.lastIndexOf(PREFIX);
      try { msg = JSON.parse(line.slice(tail + PREFIX.length)); } catch { this.log('bad protocol line dropped'); return; }
    }
    switch (msg.t) {
      case 'res': this.waiters.get(msg.id)?.(msg); break;
      case 'pong':
        this.lastPongAt = performance.now();
        Object.assign(this.info, { mode: msg.mode ?? null, pending: msg.pending ?? 0, fw: msg.fw ?? null,
                                   proto: msg.proto ?? 1, board: msg.board ?? null, chatMenu: msg.chat_menu === true,
                                   ota: msg.ota === true, battery: msg.battery ?? null,
                                   // Firmware 0.1.4+: every computer connected to the Companion.
                                   hosts: Array.isArray(msg.hosts) ? msg.hosts.slice(0, 4).map((h) => ({
                                     name: typeof h?.name === 'string' ? h.name.slice(0, 24) : '',
                                     self: h?.self === true, voice: h?.voice === true,
                                     chats: Number.isInteger(h?.chats) ? h.chats : 0,
                                   })) : null });
        this.pongs.splice(0).forEach((r) => r(true));
        break;
      case 'settings':
        if (msg.v && typeof msg.v === 'object') {
          this.setSettings({ v: msg.v, color: msg.color, muted: !!msg.muted });
          if (typeof msg.v.agent_auto === 'number') this.info.mode = msg.v.agent_auto >= 0.5 ? 'auto' : 'ask';
        }
        break;
      case 'chat_step':
        if (msg.dir === -1 || msg.dir === 1) {
          try { this.voice.agent?.stepSelection(msg.dir); this.sendVoiceSelection(true); this.emit('change'); }
          catch (error) { this.log(`chat selection: ${error.message}`); }
        }
        break;
      case 'voice_offer':
      case 'voice_audio':
      case 'voice_end': {
        // Push-to-talk sessions (>= 0x40000000) go to the agent, wake-word ones to the commands.
        const handler = Number.isInteger(msg.id) && msg.id >= 0x40000000 ? this.voice.agent : this.voice.commands;
        if (this.voiceResources?.paused) break;
        // Ask for IMA ADPCM on accept (firmware 0.1.4+; older firmware ignores it and sends PCM)
        // and hand the handlers PCM either way.
        if (msg.t === 'voice_audio' && msg.adpcm !== undefined) {
          const pcm = decodeImaLine(msg.adpcm);
          if (!pcm) break;
          msg = { t: 'voice_audio', id: msg.id, pcm: pcm.toString('base64') };
        }
        const reply = (o) => this.send(o.t === 'voice_reply' && o.action === 'accept' ? { ...o, codec: 'ima' } : o);
        try { handler?.handle(msg, reply); } catch (e) { this.log(`voice: ${e.message}`); }
        break;
      }
      case 'ota':
        this.update.onMessage(msg);
        break;
      case 'voice_effect':
        this.log(`voice: ${msg.kind} ${msg.ok ? 'applied' : 'rejected'}${msg.kind === 'brightness' || msg.kind === 'volume' ? ` (${msg.before} -> ${msg.after})` : ''}`);
        break;
      default: break;
    }
  }

  setSettings(s) {
    if (JSON.stringify(s) === JSON.stringify(this.settings)) return;
    this.settings = s;
    this.rev++;
    for (const r of this.revWaiters) r();
    this.revWaiters.clear();
  }

  // Long-poll: resolves as soon as the revision differs from `since` (or after timeout).
  waitSettings(since, timeoutMs) {
    const snapshot = () => ({ rev: this.rev, settings: this.settings });
    if (since === null || since !== this.rev) return Promise.resolve(snapshot());
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.revWaiters.delete(done); resolve(snapshot()); };
      const t = setTimeout(done, timeoutMs);
      this.revWaiters.add(done);
    });
  }

  send(obj) {
    if (!this.stream) throw new Error('companion not connected');
    this.stream.write(Buffer.from(`${PREFIX}${asciiJson(obj)}\n`, 'latin1'));
  }

  selectVoiceChat(key) {
    if (!this.voice.agent?.select(key)) return false;
    this.sendVoiceSelection(true);
    return true;
  }

  sendVoiceSelection(force = false) {
    if (!this.stream || !this.info.chatMenu || this.update.busy()) return;
    const voice = this.voice.agent;
    const options = voice?.options ?? [];
    const key = voice?.selected ?? 'auto';
    const index = key === 'auto' ? 0 : options.findIndex(option => option.key === key) + 1;
    const title = voice?.target?.chat.name ?? '';
    const label = title.normalize('NFKD').replace(/[^ -~]/g, '').trim().slice(0, 13);
    const msg = { t: 'chat_target', index, count: options.length, auto: key === 'auto', title: label };
    const signature = JSON.stringify(msg);
    if (!force && signature === this.voiceSelectionPacket && Date.now() - this.voiceSelectionSentAt < 5000) return;
    // With several computers on one Companion, push-to-talk goes to the one whose chat was
    // used last: tell it how long ago (ms) this target was active (firmware 0.1.4+).
    const updatedAt = voice?.target?.chat.updatedAt;
    const age = Number.isFinite(updatedAt) ? Math.max(0, Math.min(86_399_000, Date.now() - updatedAt)) : undefined;
    try { this.send(age === undefined ? msg : { ...msg, age: Math.round(age) }); } catch { return; }
    this.voiceSelectionPacket = signature;
    this.voiceSelectionSentAt = Date.now();
  }

  ping(timeoutMs) {
    return new Promise((resolve) => {
      try { this.send({ t: 'ping' }); } catch { resolve(false); return; }
      const t = setTimeout(() => { this.pongs = this.pongs.filter((r) => r !== done); resolve(false); }, timeoutMs);
      const done = (ok) => { clearTimeout(t); resolve(ok); };
      this.pongs.push(done);
    });
  }

  request(agent, text, ask, timeoutS) {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const finish = (res) => { clearTimeout(t); this.waiters.delete(id); resolve(res); };
      const t = setTimeout(() => {
        this.log(`request #${id} timed out`);
        try { this.send({ t: 'cancel', id }); } catch { /* gone */ }
        finish({ decision: 'none', by: 'timeout' });
      }, timeoutS * 1000);
      this.waiters.set(id, (msg) => {
        this.log(`request #${id}: ${msg.d} (${msg.by})`);
        finish({ decision: msg.d ?? 'none', by: msg.by ?? 'unknown' });
      });
      try {
        this.send({ t: 'req', id, agent: agent.slice(0, 15), text: text.slice(0, 119), ask: !!ask });
        this.voice.agent?.noteAgent?.(agent);
        this.log(`request #${id} from ${agent}: ${text.slice(0, 80)}`);
        this.emit('change');
      } catch (e) {
        finish({ decision: 'none', by: `error: ${e.message}` });
      }
    });
  }

  stop() {
    this.voiceResources?.close();
    this.paused = true;
    clearInterval(this.timer);
    this.close();
    this.voice.commands?.close();
    this.voice.agent?.close();
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) {
      reject(new Error('expected application/json')); return;
    }
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else parts.push(c);
    });
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('expected a JSON object');
        resolve(data);
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function makeHandler(dev) {
  const resources = dev.voiceResources = new VoiceResources({
    services: () => [dev.voice.commands?.whisper, dev.voice.agent?.whisper],
    busy: () => !!(dev.voice.commands?.session != null || dev.voice.commands?.processing || dev.voice.agent?.recording || dev.voice.agent?.busy),
    log: dev.log,
  });
  const json = (res, code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };
  const sendOk = (res, msg) => {
    try { dev.send(msg); json(res, 200, { ok: true }); } catch (e) { json(res, 200, { ok: false, error: e.message }); }
  };
  return async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET') {
      if (url.pathname === '/v1/voice/gpu') return json(res, 200, resources.status);
      if (url.pathname === '/v1/health') {
        const ok = dev.connected() && (performance.now() - dev.lastPongAt < 1500 || await dev.ping(1000));
        if (ok) dev.sendVoiceSelection();
        return json(res, 200, {
          connected: ok, computer: computerName(), port: dev.path, transport: dev.transport,
          ...dev.info, bridge: 'app', voice: dev.voice.agent?.status ?? null,
          voiceChat: dev.voice.agent?.chat ?? null, voiceChatOptions: dev.voice.agent?.options ?? [],
          voiceChatSelected: dev.voice.agent?.selected ?? 'auto', detectedChat: dev.detectedChat?.name ?? null,
          voiceMeasurements: dev.voice.agent?.measurements ?? [],
          voiceWarmup: dev.voice.agent?.whisper?.warmupState ?? null, voiceGpuPaused: resources.paused,
          update: dev.update.state,
        });
      }
      if (url.pathname === '/v1/settings') {
        const raw = url.searchParams.get('since');
        const since = raw === null ? null : Number.parseInt(raw, 10);
        if (raw !== null && !Number.isInteger(since)) return json(res, 400, { error: 'since must be an integer' });
        return json(res, 200, { ...await dev.waitSettings(since, 25_000), connected: dev.connected() });
      }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    let data;
    try { data = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
    if (url.pathname.startsWith('/v1/voice/gpu/')) {
      // These machine-local control operations are not callable from a browser origin.
      if (req.headers.origin) return json(res, 403, { error: 'browser origins cannot acquire GPU leases' });
      const action = url.pathname.slice('/v1/voice/gpu/'.length);
      if (!['acquire', 'renew', 'release'].includes(action)) return json(res, 404, { error: 'not found' });
      try { return json(res, 200, await resources[action](data)); }
      catch (error) { return json(res, error.status ?? 500, { error: error.message }); }
    }
    switch (url.pathname) {
      case '/v1/request': {
        const timeout = Math.min(Math.max(Number(data.timeout ?? 100) || 100, 1), MAX_TIMEOUT_S);
        if (!dev.connected()) return json(res, 200, { decision: 'none', by: 'disconnected' });
        return json(res, 200, await dev.request(String(data.agent ?? 'agent'), String(data.text ?? ''), data.ask, timeout));
      }
      case '/v1/status':
        if (!['working', 'done', 'idle'].includes(data.state)) return json(res, 400, { error: 'state must be working, done or idle' });
        if (data.state === 'working' && data.agent === 'Codex' && typeof data.chatId === 'string'
            && /^[a-zA-Z0-9_-]{1,128}$/.test(data.chatId)) {
          dev.detectedChat = { agent: 'Codex', id: data.chatId, name: 'Codex' };
          dev.voice.agent?.noteChat({ ...dev.detectedChat, promptHash: data.promptHash });
        }
        if (data.state === 'done' && data.agent === 'Codex' && dev.voice.agent?.watchesCodexCompletion(data.chatId)) {
          return json(res, 200, { ok: true });
        }
        return sendOk(res, { t: 'status', s: data.state });
      case '/v1/pair':
        // Opens pairing on the Companion (90 s) for one more computer; this one stays connected.
        return sendOk(res, { t: 'pair' });
      case '/v1/command':
        if (!COMMANDS.has(data.command)) return json(res, 400, { error: `command must be one of ${[...COMMANDS].sort().join(', ')}` });
        return sendOk(res, { t: 'cmd', c: data.command });
      case '/v1/settings':
      case '/v1/settings/reset': {
        if ((dev.info.proto ?? 1) < 2) return json(res, 200, { ok: false, error: 'firmware too old for settings (protocol 2)' });
        if (url.pathname === '/v1/settings/reset') return sendOk(res, { t: 'reset' });
        const v = data.v ?? {};
        const valid = v && typeof v === 'object' && !Array.isArray(v)
          && Object.values(v).every((x) => typeof x === 'number' && Number.isFinite(x));
        if (!valid) return json(res, 400, { error: 'v must map setting names to numbers' });
        const msg = { t: 'set', v };
        if (Number.isInteger(data.color) && data.color >= 0 && data.color <= 0xffffff) msg.color = data.color;
        if (typeof data.muted === 'boolean') msg.muted = data.muted;
        return sendOk(res, msg);
      }
      // Firmware update without a cable. {"file": "/path/ai_companion.bin"}: starts and
      // returns; progress in /v1/health "update". The device only accepts a valid
      // image of this firmware (ESP image checks, SHA-256, project name).
      case '/v1/firmware': {
        if (typeof data.file !== 'string' || !data.file.endsWith('.bin')) return json(res, 400, { error: 'file must be a .bin path' });
        if (dev.update.busy()) return json(res, 409, { error: 'an update is already running' });
        let image;
        try { image = await fs.readFile(data.file); } catch (e) { return json(res, 400, { error: `cannot read ${data.file}: ${e.code || e.message}` }); }
        dev.update.run(image).catch(() => { /* state carries the error */ });
        return json(res, 200, { ok: true, size: image.length });
      }
      case '/v1/pause':
        dev.paused = true;
        dev.close();
        dev.log('paused, serial port released');
        return json(res, 200, { ok: true });
      case '/v1/resume':
        dev.paused = false;
        dev.log('resumed');
        void dev.tick();
        return json(res, 200, { ok: true });
      default:
        return json(res, 404, { error: 'not found' });
    }
  };
}

// Starts the bridge; rejects with EADDRINUSE if another bridge already listens.
function start({ port = 8765, log = () => {}, transport, bluetoothAddress, voice } = {}) {
  const dev = new Device(log, { transport, bluetoothAddress, voice });
  const server = http.createServer(makeHandler(dev));
  return new Promise((resolve, reject) => {
    server.once('error', (e) => { dev.stop(); reject(e); });
    server.listen(port, '127.0.0.1', () => {
      log(`listening on http://127.0.0.1:${port}`);
      resolve({ dev, stop: () => new Promise((r) => { dev.stop(); server.close(() => r()); server.closeAllConnections?.(); }) });
      void dev.tick();
    });
  });
}

module.exports = { start, COMMANDS, makeHandler };
