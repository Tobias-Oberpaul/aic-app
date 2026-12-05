'use strict';
// AI Companion user app (Electron main process).
// - Bridge: uses a bridge that already listens on 127.0.0.1:8765 (Python bridge or
//   LaunchAgent service), otherwise starts the built-in one (bridge.cjs).
// - Tray: connection state and the number of open agent requests.
// - IPC: the renderer (sandboxed, no Node) reaches the bridge only through here.
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, nativeTheme, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const bridge = require('./bridge.cjs');
const client = require('./client.cjs');
const hooks = require('./hooks.cjs');
const config = require('./config.cjs');
const voice = require('./voice.cjs');
const transports = require('./transports.cjs');
const { createStartup } = require('./startup.cjs');
const { createKitLauncher } = require('./kit-launcher.cjs');
const { downloadModel } = require('./whisper-model.cjs');
const releases = require('./releases.cjs');
const { stagePortableUpdate } = require('./portable-update.cjs');

const SMOKE = process.argv.includes('--smoke');
const SOURCE_KIT = !app.isPackaged && process.argv.includes('--source-kit');
// The portable launcher extracts Electron to a temporary directory.
const portableLauncher = process.platform === 'win32' ? process.env.PORTABLE_EXECUTABLE_FILE : undefined;
const startup = SOURCE_KIT
  ? createKitLauncher({ appDir: path.resolve(__dirname, '..'), electron: process.execPath })
  : createStartup({
  app, shell, platform: process.platform, portableLauncher,
  localAppData: process.env.LOCALAPPDATA,
  macBundle: process.platform === 'darwin' ? path.resolve(process.resourcesPath, '../..') : null,
});
const argValue = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const INDEX = path.join(__dirname, '..', 'dist', 'index.html');
// Front silhouette of the companion (packages/brand, enclosure/tools/brand_icon.py).
const APP_ICON = app.isPackaged
  ? path.join(process.resourcesPath, 'brand', 'icon-1024.png')
  : path.resolve(__dirname, '../../../packages/brand/icon-1024.png');

let win = null;
let tray = null;
let own = null;                 // built-in bridge while it runs
let starting = false;
let quitting = false;
let modelDownload = null;
let release = null;
let releaseCheck = null;
let releaseTimer = null;
let firmwareDownload = false;
let bundledFirmware = null;
let stagedAppUpdate = null;
const logs = [];
const state = {
  bridge: { kind: 'none', error: null },     // app | external | none | error
  health: null,
  settings: null,                            // { v, color, muted } from the device
  settingsRev: null,
  settingsBlocked: null,                     // null | 'bridge' (bridge has no /v1/settings)
  whisperDownload: null,
  releaseStatus: 'idle',
  appInstall: 'idle',
  appReadyVersion: null,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(line) {
  logs.push(`${new Date().toTimeString().slice(0, 8)}  ${line}`);
  if (logs.length > 300) logs.splice(0, logs.length - 300);
}

// ---- tray icon (drawn, so no binary assets are needed) ----------------------

// Two eyes as rounded squares; filled = connected, outlined = not connected.
function trayIcon(filled) {
  const img = nativeImage.createEmpty();
  const mac = process.platform === 'darwin';
  const [r, g, b] = mac ? [0, 0, 0] : [0xd2, 0xe6, 0x00];
  for (const scale of [1, 2]) {
    const n = 16 * scale;
    const buf = Buffer.alloc(n * n * 4);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = ((x + 0.5) / n) * 2 - 1, v = ((y + 0.5) / n) * 2 - 1;
        // signed distance to a rounded box around (±0.42, 0), half size 0.26 x 0.4
        const qx = Math.abs(Math.abs(u) - 0.42) - 0.26 + 0.14, qy = Math.abs(v) - 0.4 + 0.14;
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.14;
        const px = 2 / n;
        const shape = filled ? -d : 0.12 - Math.abs(d + 0.06);   // ring of ~1.5 px when outlined
        const a = Math.max(0, Math.min(1, shape / px + 0.5));
        const i = (y * n + x) * 4;
        buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = Math.round(a * 255);   // BGRA
      }
    }
    img.addRepresentation({ scaleFactor: scale, width: n, height: n, buffer: nativeImage.createFromBitmap(buf, { width: n, height: n }).toPNG() });
  }
  if (mac) img.setTemplateImage(true);
  return img;
}
const ICONS = {};
const icon = (filled) => (ICONS[filled] ??= trayIcon(filled));

function updateTray() {
  if (!tray) return;
  const h = state.health;
  const pending = h?.connected ? h.pending ?? 0 : 0;
  tray.setImage(icon(!!h?.connected));
  if (process.platform === 'darwin') tray.setTitle(pending ? String(pending) : '');
  const t = TRAY_TEXT[app.getLocale().startsWith('de') ? 'de' : 'en'];
  const status = !h ? t.noBridge : h.connected ? (pending ? t.pending(pending) : t.connected) : t.disconnected;
  tray.setToolTip(`AI Companion: ${status}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false },
    { type: 'separator' },
    { label: t.open, click: showWindow },
    { label: t.quit, click: () => { quitting = true; app.quit(); } },
  ]));
}
// Tray menu text follows the system language (the window has its own choice).
const TRAY_TEXT = {
  en: { connected: 'Connected', disconnected: 'Not connected', noBridge: 'Bridge not running',
        pending: (n) => `${n} request${n === 1 ? '' : 's'} waiting`, open: 'Open AI Companion', quit: 'Quit' },
  de: { connected: 'Verbunden', disconnected: 'Nicht verbunden', noBridge: 'Bridge läuft nicht',
        pending: (n) => `${n} ${n === 1 ? 'Anfrage wartet' : 'Anfragen warten'}`, open: 'AI Companion öffnen', quit: 'Beenden' },
};

// ---- bridge -------------------------------------------------------------------

function push() {
  updateTray();
  if (win && !win.isDestroyed()) win.webContents.send('aic:state', publicState());
}
function getAppUpdate() {
  if (SOURCE_KIT) return null;
  const offer = releases.appUpdate(release, app.getVersion(), process.platform, process.arch);
  if (process.platform === 'win32' && (!app.isPackaged || !portableLauncher || !offer?.sha256)) return null;
  return offer;
}
const appInstalling = () => state.appInstall === 'downloading' || state.appInstall === 'restarting';
function getFirmwareUpdate(health = state.health) {
  if (state.bridge.kind !== 'app') return null;
  return releases.firmwareUpdate(release, health) || releases.testFirmwareUpdate(bundledFirmware?.version, health);
}
const publicState = () => ({
  ...state,
  logs: undefined,
  appUpdate: getAppUpdate()?.version ?? null,
  firmwareUpdate: getFirmwareUpdate()?.version ?? null,
  firmwareUpdateSource: getFirmwareUpdate()?.source ?? null,
  firmwareDownload,
});

function refreshRelease() {
  if (releaseCheck) return releaseCheck;
  state.releaseStatus = 'checking';
  push();
  releaseCheck = releases.fetchFeed().then((feed) => {
    release = feed;
    state.releaseStatus = feed ? 'checked' : 'unpublished';
  }).catch((error) => {
    state.releaseStatus = 'error';
    log(`release check: ${error.message}`);
  }).finally(() => {
    releaseCheck = null;
    if (!quitting) push();
  });
  return releaseCheck;
}

async function installOfferedFirmware(version, source) {
  const offer = getFirmwareUpdate();
  const dev = own?.dev;
  const stream = dev?.stream;
  if (!offer || version !== offer.version || (offer.source ?? null) !== source ||
      !stream || firmwareDownload || appInstalling() || dev.update.busy()) {
    return { ok: false, error: 'Firmware update no longer available' };
  }
  firmwareDownload = true;
  push();
  try {
    const image = offer.source === 'bundled' ? bundledFirmware.image : await releases.downloadFirmware(offer);
    const current = getFirmwareUpdate({ ...dev.info, connected: true });
    if (quitting || own?.dev !== dev || dev.stream !== stream ||
        current?.version !== offer.version || current.source !== offer.source ||
        dev.update.busy()) {
      return { ok: false, error: 'Companion or release changed during download' };
    }
    // The existing OTA state reports progress and device-side errors.
    dev.update.run(image).catch((error) => log(`firmware update: ${error.message}`));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  } finally {
    firmwareDownload = false;
    if (!quitting) push();
  }
}

async function ensureBridge() {
  const h = await client.health();
  if (h) {
    state.health = h;
    state.bridge = { kind: own ? 'app' : 'external', error: null };
    return;
  }
  state.health = null;
  if (own || starting) return;
  starting = true;
  try {
    own = await bridge.start({ port: client.PORT, log, ...bridgeOptions() });
    own.dev.on('change', () => refreshHealth(true));
    own.dev.on('log', log);
    state.bridge = { kind: 'app', error: null };
  } catch (e) {
    // EADDRINUSE: another bridge is just starting up; it answers on the next round.
    state.bridge = { kind: e.code === 'EADDRINUSE' ? 'external' : 'error', error: e.code === 'EADDRINUSE' ? null : e.message };
  } finally {
    starting = false;
  }
}

// Transport and voice handlers from the settings (config.cjs).
const { LoopbackChatVoice } = require('./loopback-chat-voice.cjs');
const { CodexChatVoice, localEndpoint } = require('./codex-chat-voice.cjs');

function bridgeOptions() {
  const c = config.effective();
  const opts = { transport: c.transport, voice: {} };
  if (c.status.voiceCommands) {
    const commands = new voice.VoiceCommands({ whisper: new voice.Whisper({ cli: c.whisperCli, model: c.whisperModel, log }), log });
    commands.start().catch((e) => log(`voice commands: ${e.message}`));
    opts.voice.commands = commands;
  }
  const endpoint = localEndpoint(process.env.AIC_CODEX_APP_SERVER_URL);
  const localAdapters = [
    { agent: 'Kiro', ports: process.env.AIC_KIRO_ACP_PORTS || process.env.AIC_KIRO_ACP_PORT, token: process.env.AIC_KIRO_ACP_TOKEN },
    { agent: 'Claude Code', ports: process.env.AIC_CLAUDE_CHANNEL_PORTS || process.env.AIC_CLAUDE_CHANNEL_PORT,
      token: process.env.AIC_CLAUDE_CHANNEL_TOKEN, handoffOnly: true },
  ].flatMap(({ ports, ...options }) => !ports || !(options.token?.length >= 24) ? [] :
    [...new Set(ports.split(',').map(Number))]
      .filter(port => Number.isInteger(port) && port > 0 && port <= 65535)
      .map(port => ({ ...options, port })));
  if (c.kiroVoice && c.status.whisper) {
    const whisper = new voice.Whisper({ cli: c.whisperCli, model: c.whisperModel, log, audioContext: null, timeoutMs: 600_000 });
    const chats = [new CodexChatVoice({ endpoint, findExecutable: config.findCodexExecutable, log })];
    for (const options of localAdapters) chats.push(new LoopbackChatVoice(options));
    opts.voice.agent = new voice.ChatVoice({ chats, whisper, log, selected: c.voiceChatSelection,
      onSelection: (voiceChatSelection) => config.save({ voiceChatSelection }),
    });
    whisper.start({ warmCuda: true }).catch((e) => log(`agent Whisper: ${e.message}`));
  }
  log(`bridge: ${c.transport === 'auto' ? 'Bluetooth, then USB' : c.transport.toUpperCase()}` +
      `, voice commands ${opts.voice.commands ? 'on' : 'off'}`);
  return opts;
}

// Settings changed: restart the built-in bridge with them (an external one is not ours).
async function restartBridge() {
  if (!own) return;
  const old = own;
  own = null;
  await old.stop();
  await refreshHealth();
}

let refreshing = false;
let refreshQueued = false;
async function refreshHealth(connectionChanged = false) {
  if (refreshing) {
    if (connectionChanged) refreshQueued = true;
    return;
  }
  refreshing = true;
  try {
    const before = JSON.stringify([state.health, state.bridge]);
    await ensureBridge();
    if (JSON.stringify([state.health, state.bridge]) !== before) push();
  } finally {
    refreshing = false;
    if (refreshQueued) {
      refreshQueued = false;
      void refreshHealth();
    }
  }
}

async function healthLoop() {
  for (;;) { await refreshHealth(); await sleep(2000); }
}

// Long-poll /v1/settings: the device reports every change (menu, buttons, voice, app).
async function settingsLoop() {
  let since = null;
  for (;;) {
    if (!state.health) { since = null; await sleep(1000); continue; }
    try {
      const r = await client.get(`/v1/settings${since === null ? '' : `?since=${since}`}`, 30_000);
      if (r.status === 404) {                     // Python bridge from before protocol 2
        if (state.settingsBlocked !== 'bridge') { state.settingsBlocked = 'bridge'; state.settings = null; push(); }
        since = null;
        await sleep(5000);
        continue;
      }
      if (r.status !== 200 || !r.json) throw new Error(`HTTP ${r.status}`);
      since = r.json.rev;
      state.settingsBlocked = null;
      state.settings = r.json.settings;
      state.settingsRev = r.json.rev;
      push();
    } catch {
      since = null;
      await sleep(1000);
    }
  }
}

// ---- window -------------------------------------------------------------------

function createWindow() {
  win = new BrowserWindow({
    width: 880, height: 680, minWidth: 720, minHeight: 540,
    show: false,
    title: 'AI Companion',
    icon: APP_ICON,                            // Windows / Linux; macOS uses the bundle icon
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#090909' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  win.setMenuBarVisibility(false);
  const page = argValue('page');
  win.loadFile(INDEX, page ? { hash: page } : undefined);
  // nothing outside the app opens in the window
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window keeps the app in the menu bar (macOS: also out of the Dock).
  win.on('close', (e) => {
    if (!quitting && !SMOKE) { e.preventDefault(); win.hide(); app.dock?.hide(); }
  });
  win.once('ready-to-show', () => {
    // Started at login: only the menu bar icon, no window, no Dock icon.
    const atLogin = app.getLoginItemSettings().wasOpenedAtLogin || process.argv.includes('--hidden');
    if (!atLogin || SMOKE) win.show();
    else app.dock?.hide();
  });
  if (SMOKE) win.webContents.once('did-finish-load', smokeTest);
}

function showWindow() {
  if (!win) createWindow();
  app.dock?.show().then(() => { if (!app.isPackaged) app.dock.setIcon(APP_ICON); }).catch(() => {});
  win.show();
  win.focus();
}

// `electron . --smoke [--page=device] [--smoke-out=file.png]`: render, screenshot, report, quit.
async function smokeTest() {
  await sleep(Number(argValue('smoke-wait') || 3500));
  const out = argValue('smoke-out') || path.join(os.tmpdir(), 'aic-user-smoke.png');
  const image = await win.webContents.capturePage();
  await fs.writeFile(out, image.toPNG());
  const report = await win.webContents.executeJavaScript(
    'JSON.stringify({ href: location.hash, title: document.title, lang: document.documentElement.lang, text: document.body.innerText.slice(0, 1500), errors: window.__errors || [] })');
  console.log(`[smoke] screenshot ${out}`);
  console.log(`[smoke] state ${JSON.stringify(publicState())}`);
  console.log(`[smoke] page ${report}`);
  quitting = true;
  if (process.env.AIC_TRACE) console.log('[quit] smoke quit');
  app.quit();
}

// ---- IPC ----------------------------------------------------------------------

// Only our own page may call into the main process.
function trusted(event) {
  const url = event.senderFrame?.url || '';
  return url.startsWith('file://') && decodeURIComponent(new URL(url).pathname).endsWith('/dist/index.html');
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event)) throw new Error('untrusted sender');
    return fn(...args);
  });
}
const bridgeResult = (r) => (r.status === 200 && r.json ? r.json : { ok: false, error: r.json?.error || `HTTP ${r.status}` });

function registerIpc() {
  handle('aic:getState', () => publicState());
  handle('aic:checkReleases', refreshRelease);
  handle('aic:applyAppUpdate', async (version) => {
    const offer = getAppUpdate();
    if (!offer || version !== offer.version || stagedAppUpdate || appInstalling() || firmwareDownload ||
        own?.dev.update.busy() || state.health?.update?.state === 'running') return { ok: false };
    if (process.platform === 'darwin') {
      await shell.openExternal(offer.url);
      return { ok: true };
    }
    state.appInstall = 'downloading';
    push();
    try {
      const staged = await stagePortableUpdate({ offer, launcher: portableLauncher, permanentLauncher: startup.permanentLauncher,
        userData: app.getPath('userData') });
      if (quitting) {
        await staged.dispose();
        return { ok: false };
      }
      stagedAppUpdate = staged;
      state.appReadyVersion = version;
      state.appInstall = 'ready';
      push();
      return { ok: true };
    } catch (error) {
      log(`app update: ${error.message}`);
      state.appInstall = 'error';
      if (!quitting) push();
      return { ok: false };
    }
  });
  handle('aic:restartForAppUpdate', async (version) => {
    if (!stagedAppUpdate || version !== state.appReadyVersion || appInstalling() || firmwareDownload ||
        own?.dev.update.busy() || state.health?.update?.state === 'running') return { ok: false };
    const staged = stagedAppUpdate;
    stagedAppUpdate = null;
    state.appInstall = 'restarting';
    push();
    try {
      await staged.start();
      state.appReadyVersion = null;
      setImmediate(() => app.quit());
      return { ok: true };
    } catch (error) {
      state.appReadyVersion = null;
      log(`app update: ${error.message}`);
      state.appInstall = 'error';
      if (!quitting) push();
      return { ok: false };
    }
  });
  handle('aic:installFirmwareUpdate', installOfferedFirmware);
  handle('aic:setSettings', async (payload) => {
    const body = {};
    if (payload && typeof payload.v === 'object') {
      body.v = Object.fromEntries(Object.entries(payload.v).filter(([k, x]) => /^[a-z_]{1,24}$/.test(k) && Number.isFinite(x)));
    }
    if (Number.isInteger(payload?.color)) body.color = payload.color;
    if (typeof payload?.muted === 'boolean') body.muted = payload.muted;
    return bridgeResult(await client.post('/v1/settings', body));
  });
  handle('aic:resetSettings', async () => bridgeResult(await client.post('/v1/settings/reset')));
  handle('aic:command', async (name) => {
    if (!bridge.COMMANDS.has(name)) return { ok: false, error: 'unknown command' };
    return bridgeResult(await client.post('/v1/command', { command: name }));
  });
  handle('aic:hooks', (action) => {
    if (action === 'install') return hooks.install();
    if (action === 'uninstall') return hooks.uninstall();
    return hooks.status();
  });
  handle('aic:getPolicy', () => hooks.readPolicy());
  handle('aic:setPolicy', (policy) => hooks.writePolicy(policy ?? {}));
  handle('aic:getApp', () => ({
    version: app.getVersion(),
    platform: process.platform,
    languages: app.getPreferredSystemLanguages(),
    ...startup.status(),
    logs: logs.slice(-80),
  }));
  handle('aic:selectVoiceChat', async (key) => {
    const ok = own?.dev.selectVoiceChat(key) ?? false;
    if (ok) await refreshHealth();
    return { ok };
  });
  handle('aic:getConfig', () => config.effective());
  handle('aic:downloadWhisperModel', async () => {
    const current = config.effective();
    if (modelDownload || !current.status.whisperRuntime || current.status.whisperModel) return current;
    const controller = new AbortController();
    modelDownload = controller;
    const updateDownload = (value) => {
      state.whisperDownload = value;
      push();
    };
    updateDownload({ percent: 0 });
    try {
      await downloadModel(config.downloadedModelPath(), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2 * 60 * 60 * 1000)]),
        progress: (percent) => updateDownload({ percent }),
      });
      if (!quitting) await restartBridge();
      updateDownload({ complete: true });
    } catch (error) {
      if (controller.signal.aborted) {
        updateDownload(null);
      } else {
        log(`Whisper model download: ${error.message}`);
        updateDownload({ failed: true });
      }
    } finally {
      modelDownload = null;
    }
    return config.effective();
  });
  handle('aic:cancelWhisperDownload', () => modelDownload?.abort());
  handle('aic:setConfig', async (next) => {
    config.save(next ?? {});
    await restartBridge();
    return config.effective();
  });
  // Firmware update without a cable: pick the image, the bridge sends it (firmware-update.cjs).
  handle('aic:pickFirmware', async () => {
    const build = path.resolve(__dirname, '../../../firmware/build');
    const r = await dialog.showOpenDialog(win, {
      title: 'Firmware', properties: ['openFile'], filters: [{ name: 'Firmware', extensions: ['bin'] }],
      defaultPath: !app.isPackaged ? path.join(build, 'ai_companion.bin') : undefined,
    });
    if (r.canceled) return null;
    const file = r.filePaths[0];
    const stat = await fs.stat(file).catch(() => null);
    return stat ? { file, name: path.basename(file), size: stat.size, modified: stat.mtimeMs } : null;
  });
  handle('aic:updateFirmware', async (file) => {
    if (appInstalling()) return { ok: false, error: 'App update running' };
    if (typeof file !== 'string' || !file.endsWith('.bin')) return { ok: false, error: 'not a .bin file' };
    return bridgeResult(await client.post('/v1/firmware', { file }, 15_000));
  });
  handle('aic:pickFolder', async (current) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: typeof current === 'string' && current ? current : undefined });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('aic:setOpenAtLogin', async (on) => {
    try {
      return await startup.setOpenAtLogin(!!on);
    } catch (error) {
      log(`start at login: ${error.message}`);
      throw error;
    }
  });
}

// ---- lifecycle ----------------------------------------------------------------

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--hidden')) showWindow();
  });
  app.whenReady().then(async () => {
    if (app.isPackaged && process.platform === 'win32') {
      const image = await fs.readFile(path.join(__dirname, '../dist/companion/test-firmware.bin'))
        .catch((error) => { if (error.code !== 'ENOENT') log(`test firmware: ${error.message}`); });
      if (image) {
        try {
          const version = releases.imageVersion(image);
          if (version === app.getVersion()) bundledFirmware = { image, version };
        } catch (error) { log(`test firmware: ${error.message}`); }
      }
    }
    if (!SMOKE) {
      await startup.initialize().catch((error) => log(`start at login: ${error.message}`));
      const updateError = await fs.readFile(path.join(app.getPath('userData'), 'portable-update-error.txt'), 'utf8').catch(() => null);
      if (updateError) {
        state.appInstall = 'error';
        log(`app update: ${updateError}`);
      }
    }
    registerIpc();
    if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(APP_ICON);   // dev: no bundle icon yet
    if (!SMOKE) {
      tray = new Tray(icon(false));
      tray.on('click', () => { if (process.platform !== 'darwin') showWindow(); });
      updateTray();
    }
    createWindow();
    healthLoop();
    settingsLoop();
    if ((app.isPackaged || SOURCE_KIT) && !SMOKE) {
      refreshRelease();
      releaseTimer = setInterval(refreshRelease, 4 * 60 * 60 * 1000);
    }
  });
  app.on('activate', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    clearInterval(releaseTimer);
    modelDownload?.abort();
  });
  app.on('window-all-closed', () => { if (SMOKE) app.quit(); /* otherwise keep running in the tray */ });
  // Release the companion (Bluetooth, serial port) first, then really exit: the
  // Bluetooth stack keeps native handles that would otherwise hold the process.
  app.on('will-quit', (e) => {
    if (process.env.AIC_TRACE) console.log('[quit] will-quit');
    e.preventDefault();
    const bridgeStopped = own ? own.stop() : Promise.resolve();
    const updateDiscarded = stagedAppUpdate?.dispose();
    own = null;
    Promise.race([Promise.allSettled([bridgeStopped, updateDiscarded]), sleep(1500)]).finally(() => {
      transports.shutdownBluetooth();
      if (process.env.AIC_TRACE) console.log('[quit] exit');
      app.exit(0);
    });
  });
}
