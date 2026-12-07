'use strict';
// App settings (userData/config.json) for the built-in bridge: transport and voice.
// Paths that are not set are detected (whisper.cpp, its model, the Kiro CLI).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { app } = require('electron');
const { MODEL_FILE, MODEL_BYTES } = require('./whisper-model.cjs');

const TRANSPORTS = ['auto', 'usb', 'ble'];
const DEFAULTS = {
  transport: 'auto',          // Bluetooth first, then USB
  voiceCommands: false,       // "Hallo â€¦" + German command via whisper (else the device's own recognizer)
  voiceTarget: 'auto',
  voiceChatSelection: 'auto',
  kiroVoice: true,            // middle button held: speak a prompt to Kiro
  kiroCwd: '',                // project folder of the Kiro session
  kiroExecutable: '',
  whisperCli: '',
  whisperModel: '',
};

const file = () => path.join(app.getPath('userData'), 'config.json');
const home = os.homedir();
const repo = path.resolve(__dirname, '../../..');     // only exists in development
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const speechData = () => path.join(app.getPath('appData'), 'ai-companion');
const downloadedModelPath = () => path.join(speechData(), 'models', MODEL_FILE);
function downloadedModel() {
  try {
    const file = downloadedModelPath();
    const stat = fs.statSync(file);
    if (stat.isFile() && stat.size === MODEL_BYTES) return file;
  } catch { /* not downloaded */ }
  return null;
}

// Apps started from the Dock / Finder get a minimal PATH: also look in the usual places.
const SEARCH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin')]
  .filter(Boolean).join(path.delimiter);
function which(name) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    return execFileSync(cmd, [name], { env: { ...process.env, PATH: SEARCH }, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      .split(/\r?\n/)[0].trim() || null;
  } catch { return null; }
}
const first = (paths) => paths.find((p) => p && isFile(p)) || null;
const run = promisify(execFile);

async function findCodexExecutable() {
  const executable = which(process.platform === 'win32' ? 'codex.exe' : 'codex');
  if (executable && isFile(executable)) return executable;
  if (process.platform === 'darwin') {
    return first([
      path.join(home, 'Applications/Codex.app/Contents/Resources/codex'),
      '/Applications/Codex.app/Contents/Resources/codex',
    ]);
  }
  if (process.platform !== 'win32') return null;
  // Explorer and Startup need not inherit the path to the Store package's CLI.
  const command = 'Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation';
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const location = stdout.trim();
    return path.isAbsolute(location) ? first([path.join(location, 'app', 'resources', 'codex.exe')]) : null;
  } catch {
    return null;
  }
}

function detect(project = '') {
  const data = speechData();
  // the AI-Companion repository: in development the app's own, otherwise the chosen project
  const repos = new Set([repo, project].filter(Boolean));
  // A local portable build can reuse the Whisper runtime and model already in its checkout.
  if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_FILE) {
    for (let dir = path.dirname(process.env.PORTABLE_EXECUTABLE_FILE); ; dir = path.dirname(dir)) {
      if (isDir(path.join(dir, 'tools', 'companion', '.local'))) repos.add(dir);
      if (dir === path.dirname(dir)) break;
    }
  }
  const roots = [...repos];
  const exe = process.platform === 'win32' ? '.exe' : '';
  const models = (dir) => { try { return fs.readdirSync(dir).filter((f) => f !== MODEL_FILE && /^ggml-.*\.bin$/.test(f)).sort().reverse().map((f) => path.join(dir, f)); } catch { return []; } };
  return {
    kiroExecutable: first([
      path.join(home, 'Applications/Kiro CLI.app/Contents/MacOS/kiro-cli-chat'),
      '/Applications/Kiro CLI.app/Contents/MacOS/kiro-cli-chat',
      which(`kiro-cli-chat${exe}`), which(`kiro-cli${exe}`),
    ]),
    claudeExecutable: first([which(`claude${exe}`), path.join(home, '.local', 'bin', `claude${exe}`)]),
    whisperCli: first([
      ...roots.map((r) => path.join(r, `tools/companion/.local/kit-whisper/whisper-cli${exe}`)),
      ...roots.map((r) => path.join(r, `tools/companion/.local/whisper.cpp/build/bin/whisper-cli${exe}`)),
      ...roots.map((r) => path.join(r, `tools/companion/.local/Release/whisper-cli${exe}`)),
      path.join(data, `whisper/whisper-cli${exe}`),
      which(`whisper-cli${exe}`),
    ]),
    whisperModel: first([
      downloadedModel(),
      ...roots.map((r) => path.join(r, 'tools/companion/.local', MODEL_FILE)),
      ...models(path.join(data, 'models')),
    ]),
    // development: the repository itself, like `bridge.py --kiro-voice-cwd .`
    kiroCwd: isDir(path.join(repo, '.kiro')) ? repo : null,
  };
}

function load() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { /* first start */ }
  return { ...DEFAULTS, ...saved };
}

function save(next) {
  const clean = { ...load() };
  if (['auto', 'kiro', 'claude', 'codex'].includes(next.voiceTarget)) clean.voiceTarget = next.voiceTarget;
  if (typeof next.voiceChatSelection === 'string' && next.voiceChatSelection.length <= 160) {
    clean.voiceChatSelection = next.voiceChatSelection;
  }
  if (TRANSPORTS.includes(next.transport)) clean.transport = next.transport;
  for (const k of ['voiceCommands', 'kiroVoice']) if (typeof next[k] === 'boolean') clean[k] = next[k];
  for (const k of ['kiroCwd', 'kiroExecutable', 'whisperCli', 'whisperModel']) {
    if (typeof next[k] === 'string') clean[k] = next[k].trim();
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}

// What the bridge will use: the saved value, else the detected one, plus what is missing.
function effective() {
  const c = load();
  const d = detect(c.kiroCwd);
  const pick = (k) => c[k] || d[k] || '';
  const e = { ...c, kiroExecutable: pick('kiroExecutable'),
    whisperCli: first([c.whisperCli, d.whisperCli]) || '',
    whisperModel: first([c.whisperModel, d.whisperModel]) || '', kiroCwd: pick('kiroCwd') };
  const whisper = !!e.whisperCli && !!e.whisperModel;
  e.status = {
    whisper,
    whisperRuntime: !!e.whisperCli,
    whisperModel: !!e.whisperModel,
    kiro: isFile(e.kiroExecutable),
    kiroCwd: isDir(e.kiroCwd),
    voiceCommands: e.voiceCommands && whisper,
    kiroVoice: e.kiroVoice && whisper && isFile(e.kiroExecutable) && isDir(e.kiroCwd),
  };
  return e;
}

module.exports = { load, save, effective, downloadedModelPath, findCodexExecutable, TRANSPORTS };
