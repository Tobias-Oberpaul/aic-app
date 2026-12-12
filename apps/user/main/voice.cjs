'use strict';
// Voice for the built-in bridge, the Node counterpart of tools/companion/voice_host.py
// (wake word "Hallo …" -> local German commands) and kiro_voice.py (middle button held
// -> transcript -> Kiro ACP prompt). Both transcribe locally with whisper.cpp; no audio
// leaves the computer. The device asks the host first and falls back to its own
// recognizer when nobody accepts within 400 ms (firmware/main/voice.c).
const { createHash, randomUUID } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const RATE = 16000;
const MAX_COMMAND_BYTES = 5 * RATE * 2;
const MAX_AGENT_BYTES = 120 * RATE * 2;
const AUDIO_CONTEXT = 384;                  // whisper 20 ms tokens: ~7 s context for 5 s clips
const MIN_VOICED = RATE * 80 / 1000;        // samples
const LEAD_IN_BYTES = RATE * 250 / 1000 * 2;
const END_SILENCE = RATE * 360 / 1000;      // samples
const RMS_THRESHOLD = 120;

// ---- German command words (same rules as voice_host.py) -------------------------

const COMMAND_WORDS = {
  stop: /\b(?:stopp?|hör auf zuzuhören)\b/u,
  brighter: /\b(?:heller(?:er)?|mehr licht)\b/u,
  darker: /\b(?:dunkler|weniger licht)\b/u,
  volume_up: /\blauter\b/u,
  volume_down: /\b(?:leiser|musik\s*(?:leiser?|lizer))\b/u,
  unmute: /\b(?:(?:ton|musik) (?:wieder )?an|nicht mehr stumm)\b/u,
  mute: /\b(?:(?:ton|musik) aus|stumm schalten|stumm)\b/u,
  sing: /\b(?:lied|singen)\b/u,
};
const LIMITS = { hell: 'brighter', dunkel: 'darker', laut: 'volume_up', leise: 'volume_down' };
const ADJUSTMENTS = new Set(Object.values(LIMITS));
const UNITS = ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun'];
const TEENS = ['zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
const TENS = ['zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];
const NUMBERS = new Map([...UNITS, ...TEENS].map((w, n) => [w, n]));
TENS.forEach((tens, i) => {
  NUMBERS.set(tens, (i + 2) * 10);
  ['ein', ...UNITS.slice(2)].forEach((unit, u) => NUMBERS.set(`${unit}und${tens}`, (i + 2) * 10 + u + 1));
});
NUMBERS.set('ein', 1); NUMBERS.set('hundert', 100); NUMBERS.set('einhundert', 100);
// Unicode-aware word boundaries for the German umlauts and ß.
const W = '[\\p{L}\\p{N}_]';
const word = (re) => new RegExp(re.source.replaceAll('\\b', `(?:(?<!${W})(?=${W})|(?<=${W})(?!${W}))`), 'u');
for (const k of Object.keys(COMMAND_WORDS)) COMMAND_WORDS[k] = word(COMMAND_WORDS[k]);
const LIMIT_RE = new RegExp(word(new RegExp(`\\bganz (${Object.keys(LIMITS).join('|')})\\b`)).source, 'gu');
const PERCENT_RE = new RegExp(`(${W}+)\\s*(?:prozent(?!${W})|%)`, 'gu');
const KEYWORD_ALIASES = {
  hella: 'brighter', hellar: 'brighter', hellara: 'brighter', hellera: 'brighter', hellerer: 'brighter',
  hellow: 'brighter', ella: 'brighter', helden: 'brighter',
  dunkla: 'darker', dunklerer: 'darker', dunkelherr: 'darker', tonkler: 'darker', tunke: 'darker',
  lautherr: 'volume_up', musiklizer: 'volume_down', 'tun aus': 'mute', 'tun an': 'unmute',
};

// Step in percentage points, 0 for the default step, null if ambiguous.
function commandAmount(text, action) {
  text = text.toLowerCase();
  if ([...text.matchAll(LIMIT_RE)].some((m) => LIMITS[m[1]] === action)) return 100;
  const q = [...text.matchAll(PERCENT_RE)].map((m) => m[1]);
  if (!q.length) return 0;
  if (q.length !== 1) return null;
  const v = /^[0-9]{1,3}$/.test(q[0]) ? Number(q[0]) : NUMBERS.get(q[0]) ?? 0;
  return v >= 1 && v <= 100 ? v : null;
}

// Ratcliff/Obershelp similarity, as Python's difflib.SequenceMatcher.ratio().
function similarity(a, b) {
  const matches = (x, y) => {
    if (!x.length || !y.length) return 0;
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < x.length; i++) {
      for (let j = 0; j < y.length; j++) {
        let k = 0;
        while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++;
        if (k > best) { best = k; bi = i; bj = j; }
      }
    }
    if (!best) return 0;
    return best + matches(x.slice(0, bi), y.slice(0, bj)) + matches(x.slice(bi + best), y.slice(bj + best));
  };
  return (2 * matches(a, b)) / (a.length + b.length || 1);
}

function commandFromText(text) {
  text = text.toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  if (text.includes('[unk]')) return 'end';
  const found = new Set(Object.entries(COMMAND_WORDS).filter(([, re]) => re.test(text)).map(([a]) => a));
  for (const m of text.matchAll(LIMIT_RE)) found.add(LIMITS[m[1]]);
  // Observed Whisper spellings; "hello" is a greeting unless the light is mentioned.
  const light = word(/\b(?:licht|bildschirm|display|helligkeit)\b/).test(text);
  if (/^(?:hella|hellar|hellara|hellera)[.!?]*$/u.test(text) ||
      (light && word(/\b(?:hella|hellar|hellara|hellera|hello)\b/).test(text))) found.add('brighter');
  if (found.has('stop')) return 'stop';
  if (found.has('unmute')) found.delete('mute');
  if (found.size) return found.size === 1 ? [...found][0] : 'end';
  const short = (text.match(new RegExp(`${W}+`, 'gu')) || []).join(' ');
  if (KEYWORD_ALIASES[short]) return KEYWORD_ALIASES[short];
  if (!short || short.includes(' ') || short === 'hello') return 'end';
  const ranked = [['heller', 'brighter'], ['dunkler', 'darker'], ['lauter', 'volume_up'], ['leiser', 'volume_down']]
    .map(([w, action]) => [similarity(short, w), action]).sort((a, b) => a[0] - b[0]);
  const [best, action] = ranked[3];
  return best >= 0.78 && best - ranked[2][0] >= 0.15 ? action : 'end';
}

// ---- whisper.cpp ---------------------------------------------------------------------

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Transcribes German speech. Keeps whisper-server running when it sits next to
// whisper-cli (model loaded once), otherwise runs whisper-cli per clip.
class Whisper {
  constructor({ cli, model, log, audioContext = AUDIO_CONTEXT, timeoutMs = 9000 }) {
    Object.assign(this, { cli, model, log, audioContext, timeoutMs });
    this.server = null;
    this.port = null;
    this.startup = null;
    this.warmupState = null;
    this.closed = false;
    this.paused = false;
    this.transcribing = 0;
    this.resumeRequested = false;
    this.warmCuda = false;
  }

  ctxArgs() { return this.audioContext ? ['-ac', String(this.audioContext)] : []; }

  start({ warmCuda = false } = {}) {
    if (this.closed) return Promise.resolve();
    this.warmCuda ||= warmCuda;
    if (this.paused) { this.resumeRequested = true; return Promise.resolve(); }
    this.startup ??= this.prepare(this.warmCuda);
    return this.startup;
  }

  async prepare(warmCuda) {
    const cuda = warmCuda && process.platform === 'win32' &&
      await fs.access(path.join(path.dirname(this.cli), 'ggml-cuda.dll')).then(() => true, () => false);
    if (cuda) this.warmupState = 'warming';
    await this.startServer();
    if (!cuda || this.closed || this.paused) return;
    if (!this.port) { this.warmupState = 'unavailable'; return; }
    try {
      // Feed the local backend a silent clip. Its result never enters ChatVoice.
      await this.infer(wav(Buffer.alloc(RATE * 2 * 3)), 45000);
      if (this.closed || this.paused) return;
      this.warmupState = 'ready';
      this.log('Whisper CUDA warm-up complete');
    } catch {
      if (this.closed || this.paused) return;
      this.warmupState = 'unavailable';
      this.log('Whisper CUDA warm-up failed; regular transcription remains available');
    }
  }

  async startServer() {
    const server = path.join(path.dirname(this.cli), `whisper-server${path.extname(this.cli)}`);
    try { await fs.access(server); } catch { return; }
    const port = await freePort();
    if (this.closed || this.paused) return;
    const process = spawn(server, ['-m', this.model, '-l', 'de', '-nt', ...this.ctxArgs(), '--host', '127.0.0.1', '--port', String(port)],
      { stdio: 'ignore', windowsHide: true });
    this.server = process;
    const clear = () => {
      if (this.server === process) { this.server = null; this.port = null; }
    };
    process.on('exit', clear);
    process.on('error', clear);
    for (let i = 0; i < 300 && this.server === process; i++) {
      const ok = await new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => { c.end(); r(true); }); c.on('error', () => r(false)); });
      if (ok && this.server === process) { this.port = port; this.log('local Whisper model ready (persistent)'); return; }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!this.closed) this.log('local Whisper server did not start; loading the model per clip');
    if (this.server === process) { process.kill(); clear(); }
  }

  async transcribe(pcm) {
    if (this.paused) throw new Error('Speech recognition is temporarily paused for a GPU task');
    this.transcribing++;
    try { return await this.transcribeClip(pcm); }
    finally { this.transcribing--; }
  }

  async transcribeClip(pcm) {
    await this.startup;
    if (this.paused) throw new Error('Speech recognition is temporarily paused for a GPU task');
    if (this.closed) throw new Error('Whisper is closed');
    const clip = wav(pcm);
    if (this.port) return this.infer(clip, this.timeoutMs);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-voice-'));
    try {
      const file = path.join(dir, 'speech.wav');
      await fs.writeFile(file, clip);
      await new Promise((resolve, reject) => execFile(this.cli,
        ['-m', this.model, '-l', 'de', '-f', file, '-otxt', '-of', path.join(dir, 'result'), '-nt', ...this.ctxArgs()],
        { timeout: this.timeoutMs, windowsHide: true }, (e) => (e ? reject(e) : resolve())));
      return (await fs.readFile(path.join(dir, 'result.txt'), 'utf8')).trim();
    } finally {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async infer(clip, timeoutMs) {
    const form = new FormData();
    form.append('file', new Blob([clip], { type: 'audio/wav' }), 'speech.wav');
    const response = await fetch('http://127.0.0.1:' + this.port + '/inference', {
      method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error('Whisper HTTP ' + response.status);
    const result = await response.json();
    if (typeof result?.text !== 'string') throw new Error('Whisper returned no text');
    return result.text.trim();
  }

  async suspend() {
    if (this.closed || this.paused) return;
    if (this.transcribing) throw Object.assign(new Error('Whisper is transcribing'), { status: 409 });
    this.resumeRequested = !!this.startup;
    this.paused = true;
    this.warmupState = 'paused';
    const server = this.server;
    if (server && server.exitCode == null && server.signalCode == null) {
      await new Promise((resolve, reject) => {
        const done = (error) => {
          clearTimeout(timer);
          server.removeListener('exit', exited);
          server.removeListener('error', failed);
          error ? reject(error) : resolve();
        };
        const exited = () => done();
        const failed = error => done(error);
        const timer = setTimeout(() => done(new Error('Whisper did not release its server process')), 8000);
        server.once('exit', exited);
        server.once('error', failed);
        if (!server.kill()) done(new Error('Could not stop the Whisper server'));
      });
    }
    await this.startup?.catch(() => {});
    if (this.server === server) { this.server = null; this.port = null; }
    this.startup = null;
  }

  async resume() {
    if (this.closed || !this.paused) return;
    const restart = this.resumeRequested;
    this.paused = false;
    this.resumeRequested = false;
    this.warmupState = null;
    if (restart) await this.start({ warmCuda: this.warmCuda });
  }

  close() { this.closed = true; this.resumeRequested = false; this.server?.kill(); this.server = null; this.port = null; }
}

const decodePcm = (b64, max) => {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const pcm = Buffer.from(b64, 'base64');
  return pcm.length && pcm.length % 2 === 0 && pcm.length <= max ? pcm : null;
};

function rmsOf(pcm) {
  let sum = 0, peak = 0;
  for (let i = 0; i < pcm.length; i += 2) { const s = pcm.readInt16LE(i); sum += s * s; peak = Math.max(peak, Math.abs(s)); }
  return { rms: Math.sqrt(sum / (pcm.length / 2)), peak };
}

// ---- wake word -> command ----------------------------------------------------------

class VoiceCommands {
  constructor({ whisper, log }) {
    this.whisper = whisper;
    this.log = log;
    this.reset();
  }

  start() { return this.whisper.start(); }
  close() { this.whisper.close(); }

  reset(session) {
    if (session !== undefined && session !== this.session) return;
    this.session = null;
    this.token = null;
    this.processing = false;
    this.buffer = [];
    this.bytes = 0;
    this.voiced = this.quiet = 0;
  }

  handle(msg, send) {
    const session = msg.id;
    if (!Number.isInteger(session)) return;
    if (msg.t === 'voice_offer') {
      this.reset();
      this.session = session;
      this.token = {};
      send({ t: 'voice_reply', id: session, action: 'accept' });
    } else if (msg.t === 'voice_end') {
      this.reset(session);
    } else if (msg.t === 'voice_audio') {
      if (this.session !== session || this.processing) return;
      const pcm = decodePcm(msg.pcm, 2048);   // PCM lines are 512 bytes, decoded ADPCM lines 1024
      if (!pcm) return;
      const loud = rmsOf(pcm).rms >= RMS_THRESHOLD;
      const samples = pcm.length / 2;
      if (!this.voiced && !loud) {           // keep a short lead-in before the speech
        this.buffer.push(pcm);
        this.bytes += pcm.length;
        while (this.bytes > LEAD_IN_BYTES && this.buffer.length > 1) this.bytes -= this.buffer.shift().length;
        return;
      }
      this.buffer.push(pcm);
      this.bytes += pcm.length;
      if (loud) {
        if (this.voiced < MIN_VOICED && MIN_VOICED <= this.voiced + samples) send({ t: 'voice_reply', id: session, action: 'speaking' });
        this.voiced += samples;
        this.quiet = 0;
      } else {
        this.quiet += samples;
      }
      if (this.voiced < MIN_VOICED && this.quiet >= END_SILENCE) {   // a click, not speech
        this.buffer = []; this.bytes = 0; this.voiced = this.quiet = 0;
        return;
      }
      if (this.quiet < END_SILENCE && this.bytes < MAX_COMMAND_BYTES) return;
      this.processing = true;
      const audio = Buffer.concat(this.buffer);
      this.buffer = []; this.bytes = 0;
      this.reply(session, this.token, audio, send);
    }
  }

  async reply(session, token, audio, send) {
    const t0 = Date.now();
    let action = 'end', amount = 0;
    try {
      const text = await this.whisper.transcribe(audio);
      action = commandFromText(text);
      amount = ADJUSTMENTS.has(action) ? commandAmount(text, action) : 0;
      if (amount === null) action = 'end';
      this.log(`voice command: ${action} (${((Date.now() - t0) / 1000).toFixed(2)} s)`);
    } catch (e) {
      this.log(`local transcription failed: ${e.message}`);
    }
    if (token !== this.token) return;           // the device moved on meanwhile
    try {
      if (action === 'end') {
        // Unclear: the device keeps its window open for the next try.
        this.voiced = this.quiet = 0;
        this.processing = false;
        send({ t: 'voice_reply', id: session, action: 'unclear' });
      } else {
        send({ t: 'voice_reply', id: session, action, ...(amount ? { amount } : {}) });
      }
    } catch { /* disconnected */ }
  }
}

// ---- middle button -> Kiro --------------------------------------------------------------

class KiroVoice {
  constructor({ executable, cwd, whisper, log, onState, agent = 'kiro' }) {
    Object.assign(this, { executable, cwd, whisper, log, agent, onState });
    this.closed = false;
    this.capture = null;
    this.chunks = [];
    this.bytes = 0;
    this.busy = false;
    this.proc = null;
    this.session = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  close() { this.closed = true; this.reset(); this.disconnect(); }
  reset() { this.capture = null; this.chunks = []; this.bytes = 0; }

  handle(msg, send) {
    const session = msg.id;
    if (msg.t === 'voice_offer') {
      if (this.busy || this.capture !== null) return;   // no reply: the device gives up
      send({ t: 'voice_reply', id: session, action: 'accept' });
      this.capture = session;
      this.onState('listening');
    } else if (session === this.capture) {
      if (msg.t === 'voice_end') {
        const audio = Buffer.concat(this.chunks);
        this.reset();
        // At least 250 ms and actual speech: Whisper turns silence into phantom text
        // ("Vielen Dank."), which must never become a prompt.
        if (audio.length >= RATE / 4 * 2 && rmsOf(audio).rms >= RMS_THRESHOLD / 2) {
          this.busy = true;
          this.submit(audio, send).finally(() => { this.busy = false; });
        } else {
          this.onState('unclear');
        }
      } else {
        const pcm = decodePcm(msg.pcm, MAX_AGENT_BYTES);
        if (!pcm || this.bytes + pcm.length > MAX_AGENT_BYTES) { this.reset(); this.onState('unclear'); return; }
        this.chunks.push(pcm);
        this.bytes += pcm.length;
      }
    }
  }

  async submit(audio, send) {
    try {
      this.onState('transcribing');
      send({ t: 'status', s: 'working' });
      this.log(`${this.agent} voice: transcribing locally`);
      const text = await this.whisper.transcribe(audio);
      if (this.closed) return;
      if (!text) { this.onState('unclear'); return; }
      await fs.mkdir(this.cwd, { recursive: true });
      if (this.closed) return;
      this.onState('working');
      const done = await this.submitPrompt(text);
      if (this.closed) return;
      this.onState(done ? 'done' : 'error');
      if (done) send({ t: 'status', s: 'done' });
    } catch (e) {
      if (!this.closed) this.onState('error');
      this.log(`${this.agent} voice: ${e.message}`);
      this.disconnect();
    }
  }

  async submitPrompt(text) {
    if (!this.proc) await this.connect();
    const reply = await this.request('session/prompt', {
      sessionId: this.session, content: [{ type: 'text', text }],
    }, 600_000);
    if (reply.stopReason !== 'end_turn') this.log(`Kiro voice: stopped (${reply.stopReason})`);
    return reply.stopReason === 'end_turn';
  }

  // Kiro ACP (JSON-RPC over stdio): one session per bridge run, in the project folder.
  async connect() {
    const proc = spawn(this.executable, ['acp'], { cwd: this.cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        this.onMessage(msg);
      }
    });
    proc.on('exit', () => {
      if (this.proc === proc) this.proc = null;
      for (const p of this.pending.values()) p.reject(new Error('Kiro ACP disconnected'));
      this.pending.clear();
    });
    proc.on('error', (e) => this.log(`Kiro voice: ${e.message}`));
    const init = await this.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ai-companion', version: '0.1.0' } });
    if (init.protocolVersion !== 1) throw new Error('unsupported Kiro ACP protocol version');
    const s = await this.request('session/new', { cwd: this.cwd, mcpServers: [] });
    if (!s.sessionId) throw new Error('Kiro did not create an ACP session');
    this.session = s.sessionId;
  }

  onMessage(msg) {
    if (msg.method && msg.id !== undefined) {
      // The voice channel never grants tool permissions; approvals stay on the device.
      if (msg.method === 'session/request_permission') {
        this.write({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        this.log('Kiro voice: tool permission requires an interactive client');
      } else {
        this.write({ id: msg.id, error: { code: -32601, message: 'Unsupported client request' } });
      }
    } else if (msg.id !== undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`Kiro: ${msg.error.message || 'request failed'}`));
      else p.resolve(msg.result || {});
    }
  }

  write(payload) {
    if (!this.proc) throw new Error('Kiro ACP disconnected');
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...payload })}\n`);
  }

  request(method, params, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      try { this.write({ id, method, params }); } catch (e) { this.pending.delete(id); clearTimeout(t); reject(e); }
    });
  }

  disconnect() {
    const proc = this.proc;
    this.proc = null;
    this.session = null;
    proc?.kill();
  }
}


class CliVoice extends KiroVoice {
  async submitPrompt(text) {
    const args = this.agent === 'codex'
      ? ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-']
      : ['-p', '--tools', '', '--disallowedTools', 'mcp__*', '--', 'Answer the user voice prompt supplied on stdin.'];
    return new Promise((resolve, reject) => {
      const proc = spawn(this.executable, args, {
        cwd: this.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
      this.proc = proc;
      let output = '';
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => { output = (output + chunk).slice(-2000); });
      let diagnostic = '';
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => { diagnostic = (diagnostic + chunk).slice(-600); });
      proc.stdin.on('error', () => {});
      const timer = setTimeout(() => { proc.kill(); reject(new Error('agent timed out after 90 seconds')); }, 90_000);
      const finish = () => {
        clearTimeout(timer);
        if (this.proc === proc) this.proc = null;
      };
      proc.once('error', (err) => { finish(); reject(err); });
      proc.once('close', (code) => {
        finish();
        if (code !== 0) return reject(new Error(diagnostic.trim() || `agent exited with code ${code}; check CLI sign-in`));
        if (output.trim()) this.log(`${this.agent}: ${output.trim()}`);
        resolve(true);
      });
      proc.stdin.end(text, 'utf8');
    });
  }
}

class AgentVoice {
  constructor({ executables, target, cwd, whisper, log }) {
    this.target = target;
    this.status = null;
    this.agents = new Map(Object.entries(executables).map(([agent, executable]) => [
      agent, new (agent === 'kiro' ? KiroVoice : CliVoice)({
        agent, executable, cwd: path.join(cwd, agent), whisper, log,
        onState: (phase) => { this.status = { agent, phase }; },
      }),
    ]));
    this.lastAgent = null;
    this.active = null;
  }

  noteAgent(agent) {
    const key = agent.toLowerCase().trim();
    if (this.agents.has(key)) this.lastAgent = key;
  }

  handle(msg, send) {
    if (msg.t === 'voice_offer') {
      if (this.active) return;
      if ([...this.agents.values()].some((agent) => agent.busy)) {
        send({ t: 'status', s: 'working' });
        return;
      }
      const fallback = ['codex', 'claude', 'kiro'].find((name) => this.agents.has(name));
      const key = this.agents.has(this.target) ? this.target : this.lastAgent ?? fallback;
      const agent = this.agents.get(key);
      if (!agent) return;
      agent.handle(msg, send);
      if (agent.capture === msg.id) this.active = agent;
    } else if (this.active) {
      const agent = this.active;
      agent.handle(msg, send);
      if (agent.capture === null) this.active = null;
    }
  }

  reset() {
    this.active?.reset();
    this.active = null;
  }

  close() {
    this.reset();
    for (const agent of this.agents.values()) agent.close();
  }
}

class ChatVoice {
  constructor({ chats, whisper, log, selected = 'auto', onSelection = () => {} }) {
    Object.assign(this, { chats, whisper, log, selected, onSelection });
    this.recording = null;
    this.busy = false;
    this.closed = false;
    this.status = null;
    this.measurements = [];
    this.pendingReceipts = new Map();
    this.startedAt = Math.floor(Date.now() / 1000);
    this.notifiedTurns = new Map();
    this.workingKey = null;
    this.workingSentAt = 0;
  }

  get choices() {
    const choices = new Map();
    for (const adapter of this.chats) {
      for (const chat of adapter.chats?.length ? adapter.chats : [adapter.chat]) {
        if (!chat) continue;
        const key = adapter.agent + ':' + chat.id;
        choices.set(key, { adapter, chat, key });
      }
    }
    return [...choices.values()].sort((a, b) => (b.chat.updatedAt ?? 0) - (a.chat.updatedAt ?? 0));
  }

  get options() {
    return this.choices.map(({ key, chat, adapter }) => ({ key, name: chat.name, agent: adapter.agent }));
  }

  get target() {
    const choices = this.choices;
    if (this.selected !== 'auto') return choices.find(choice => choice.key === this.selected);
    if (choices.length === 1 || Number.isFinite(choices[0]?.chat.updatedAt)) return choices[0];
  }

  get chat() { return this.target?.chat ?? null; }

  notifyAgentStatus(send) {
    if (this.closed || this.busy || this.recording) return;
    const target = this.target;
    const workingKey = target?.adapter.isWorking?.(target.chat.id) ? target.key : null;
    const now = performance.now();
    if (workingKey !== this.workingKey || (workingKey && now - this.workingSentAt >= 3000)) {
      send({ t: 'agent_activity', s: workingKey ? 'working' : 'idle' });
      this.workingKey = workingKey;
      this.workingSentAt = now;
    }
    if (workingKey) return;
    if (!target?.adapter.completion) return;
    const since = Math.max(this.startedAt, Math.floor(Date.now() / 1000) - 60);
    const turn = target.adapter.completion(target.chat.id, since);
    if (!turn || this.notifiedTurns.get(target.key) === turn.id) return;
    send({ t: 'status', s: 'done' });
    this.notifiedTurns.set(target.key, turn.id);
    this.log('Codex: notified Companion of a completed reply');
  }

  watchesCodexCompletion(chatId) {
    const adapter = this.chats.find(candidate => candidate.agent === 'Codex');
    return !!(adapter?.completionAvailable && adapter.chats.some(chat => chat.id === chatId));
  }

  select(key) {
    if (key !== 'auto' && !this.choices.some(choice => choice.key === key)) return false;
    if (key !== this.selected) {
      this.onSelection(key);
      this.selected = key;
    }
    return true;
  }

  stepSelection(direction) {
    const keys = ['auto', ...this.options.map(choice => choice.key)];
    const current = keys.indexOf(this.selected);
    return this.select(current < 0 ? 'auto' : keys[(current + direction + keys.length) % keys.length]);
  }

  noteChat({ agent, id, promptHash }) {
    if (agent === 'Codex' && typeof promptHash === 'string') {
      const key = id + ':' + promptHash;
      const pending = this.pendingReceipts.get(key);
      if (pending && performance.now() - pending.released < 300000) {
        if (!pending.ambiguous) pending.measurement.codexReceivedMs = Math.round(performance.now() - pending.released);
        this.pendingReceipts.delete(key);
      }
    }
    this.chats.find(adapter => adapter.agent === agent)?.noteChat?.(id);
  }

  handle(msg, send) {
    if (msg.t === 'voice_offer') {
      if (this.closed || this.recording) return;
      if (this.busy) { send({ t: 'status', s: 'working' }); return; }
      for (const adapter of this.chats) adapter.refreshRecordingTarget?.();
      const target = this.target;
      if (!target) return;
      const { adapter, chat } = target;
      this.recording = { id: msg.id, adapter, chatId: chat.id, chunks: [], bytes: 0, offered: performance.now() };
      this.status = { agent: adapter.agent, phase: 'listening' };
      send({ t: 'voice_reply', id: msg.id, action: 'accept' });
      return;
    }

    const recording = this.recording;
    if (!recording || recording.id !== msg.id) return;
    if (msg.t === 'voice_end') {
      this.recording = null;
      this.busy = true;
      this.submit(recording, send, performance.now()).finally(() => { this.busy = false; });
    } else if (msg.t === 'voice_audio') {
      const pcm = decodePcm(msg.pcm, MAX_AGENT_BYTES);
      if (!pcm || recording.bytes + pcm.length > MAX_AGENT_BYTES) {
        this.reset();
        this.status = { agent: recording.adapter.agent, phase: 'unclear' };
        return;
      }
      recording.chunks.push(pcm);
      recording.bytes += pcm.length;
    }
  }

  async submit(recording, send, released) {
    const { adapter, chatId, chunks } = recording;
    const measurement = { id: randomUUID(), at: Date.now(), agent: adapter.agent, phase: 'transcribing', holdMs: Math.round(released - recording.offered) };
    this.measurements.unshift(measurement);
    if (this.measurements.length > 10) this.measurements.pop();
    for (const [key, pending] of this.pendingReceipts) {
      if (!this.measurements.includes(pending.measurement) || released - pending.released >= 300000) this.pendingReceipts.delete(key);
    }
    const setPhase = phase => { measurement.phase = phase; this.status = { agent: adapter.agent, phase }; };
    let progress;
    let transcriptionStarted;
    let deliveryStarted;
    try {
      const audio = Buffer.concat(chunks);
      measurement.audioMs = Math.round(audio.length / (RATE * 2) * 1000);
      if (audio.length < RATE / 4 * 2 || rmsOf(audio).rms < RMS_THRESHOLD / 2) {
        setPhase('unclear');
        return;
      }
      setPhase('transcribing');
      const showProgress = () => {
        if (this.closed) return;
        try { send({ t: 'status', s: 'working' }); } catch { /* Device disconnected. */ }
      };
      showProgress();
      progress = setInterval(showProgress, 1000);
      transcriptionStarted = performance.now();
      const text = await this.whisper.transcribe(audio);
      measurement.whisperMs = Math.round(performance.now() - transcriptionStarted);
      if (this.closed) return;
      if (!text?.trim()) { setPhase('unclear'); return; }
      deliveryStarted = performance.now();
      if (adapter.agent === 'Codex') {
        const hash = createHash('sha256').update(text.trim()).digest('hex');
        const key = chatId + ':' + hash;
        this.pendingReceipts.set(key, { measurement, released, ambiguous: this.pendingReceipts.has(key) });
      }
      setPhase('working');
      showProgress();
      const accepted = await adapter.submitPrompt(chatId, text);
      this.log(adapter.agent + ' voice: transcription ' + Math.round(deliveryStarted - transcriptionStarted)
        + ' ms, delivery ' + Math.round(performance.now() - deliveryStarted) + ' ms');
      if (this.closed) return;
      setPhase(accepted ? (adapter.handoffOnly ? 'submitted' : 'done') : 'error');
      if (accepted && !adapter.handoffOnly) send({ t: 'status', s: 'done' });
    } catch (error) {
      if (!this.closed) setPhase('error');
      this.log(adapter.agent + ' voice: ' + error.message);
    } finally {
      const ended = performance.now();
      if (transcriptionStarted != null) measurement.whisperMs ??= Math.round(ended - transcriptionStarted);
      if (deliveryStarted != null) measurement.deliveryMs = Math.round(ended - deliveryStarted);
      measurement.totalMs = Math.round(ended - released);
      clearInterval(progress);
    }
  }

  reset() {
    this.recording = null;
    this.workingKey = null;
    if (this.status?.phase === 'listening') this.status = null;
  }

  close() {
    this.closed = true;
    this.reset();
    this.whisper.close?.();
    for (const adapter of this.chats) adapter.close();
  }
}

module.exports = { ChatVoice, Whisper, VoiceCommands, AgentVoice, commandFromText, commandAmount };
