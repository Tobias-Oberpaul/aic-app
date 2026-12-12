'use strict';
// Prepare beside the checkout; replace runtime files only after Electron exits.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile, fork, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const REPOSITORY = 'https://github.com/Tobias-Oberpaul/aic-app.git';
const CACHE = '.aic-update';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function nodeEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(ELECTRON_RUN_AS_NODE|INIT_CWD|npm_config_(local_prefix|prefix|global|workspace|workspaces)|npm_lifecycle_.*)$/i.test(key)) delete env[key];
  }
  return env;
}

async function run(command, args, cwd) {
  try {
    const { stdout } = await exec(command, args, {
      cwd, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 8 * 1024 * 1024,
      env: nodeEnvironment(),
    });
    return stdout.trim();
  } catch (cause) {
    throw new Error('The update could not complete a preparation or installation step. See the app update log for details.', { cause });
  }
}

async function rename(from, to) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { await fs.rename(from, to); return; }
    catch (error) {
      if (!['EACCES', 'EPERM', 'EBUSY'].includes(error.code) || Date.now() >= deadline) throw error;
      await sleep(250); // Windows may still be releasing an exited Electron binary.
    }
  }
}

async function inspect(root, execute = run) {
  if (await execute('git', ['branch', '--show-current'], root) !== 'main') {
    throw new Error('Switch this checkout to main before updating.');
  }
  if (await execute('git', ['status', '--porcelain', '--untracked-files=normal'], root)) {
    throw new Error('This checkout has local changes. The update was stopped to preserve your work.');
  }
  return execute('git', ['rev-parse', 'HEAD'], root);
}

async function prepare(root, { node, npm, execute = run, progress = () => {} }) {
  const original = await inspect(root, execute);
  progress('fetch');
  await execute('git', ['fetch', '--', REPOSITORY, 'main'], root);
  const target = await execute('git', ['rev-parse', 'FETCH_HEAD'], root);
  if (target === original) throw new Error('The checkout is already up to date. Restart the app to load it.');
  try { await execute('git', ['merge-base', '--is-ancestor', original, target], root); }
  catch { throw new Error('This checkout has its own commits. Automatic update cannot replace them.'); }
  const cache = path.join(root, CACHE);
  await fs.mkdir(cache, { recursive: true });
  const stage = await fs.mkdtemp(path.join(cache, 'stage-'));
  try {
    await execute('git', ['clone', '--no-hardlinks', '--no-checkout', '--', root, stage], root);
    await execute('git', ['checkout', '--detach', target], stage);
    progress('dependencies');
    for (const cwd of [stage, path.join(stage, 'apps/user')]) {
      await execute(node, [npm, 'ci', '--prefix', cwd, '--include=dev', '--no-audit', '--no-fund'], cwd);
      await fs.mkdir(path.join(cwd, 'node_modules'), { recursive: true });
    }
    await execute(node, ['-e', "require('node:fs').accessSync(require('electron'), require('node:fs').constants.X_OK)"], path.join(stage, 'apps/user'));
    progress('build');
    await execute(node, [path.join(stage, 'apps/user/build.mjs')], stage);
    // The source checkout may have changed while dependencies were installed.
    if (await inspect(root, execute) !== original) throw new Error('The checkout changed during preparation. Try again.');
    return { root, stage, original, target };
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function refreshLauncher(root) {
  const appDir = path.join(root, 'apps/user');
  const electron = require(path.join(appDir, 'node_modules/electron'));
  delete require.cache[require.resolve(path.join(appDir, 'main/kit-launcher.cjs'))];
  const { createKitLauncher } = require(path.join(appDir, 'main/kit-launcher.cjs'));
  const launcher = createKitLauncher({ appDir, electron });
  const enabled = launcher.status().openAtLogin;
  await launcher.createShortcut();
  await launcher.setOpenAtLogin(enabled);
  return launcher.program();
}

async function launchApp(root, program) {
  const child = spawn(program, [path.join(root, 'apps/user'), '--source-kit'], {
    cwd: root, detached: true, stdio: 'ignore', windowsHide: true,
    env: nodeEnvironment(),
  });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}

async function showRecoveryError(root) {
  const message = 'AI Companion could not restart after the update. Your previous app files were retained. ' +
    'Reopen the app from its shortcut. Update details: ' + path.join(root, CACHE, 'update.log');
  try {
    if (process.platform === 'win32') {
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:AIC_UPDATE_MESSAGE, 'AI Companion update') | Out-Null"],
      { windowsHide: true, timeout: 60_000, env: { ...nodeEnvironment(), AIC_UPDATE_MESSAGE: message } });
    } else if (process.platform === 'darwin') {
      await exec('osascript', ['-e', 'display alert "AI Companion update" message ' + JSON.stringify(message)], { timeout: 60_000 });
    }
  } catch { /* The persisted result and logs remain available on next launch. */ }
}

async function applyPrepared(prepared, { execute = run, refresh = refreshLauncher, launch = launchApp } = {}) {
  const { root, stage, original, target } = prepared;
  if (await inspect(root, execute) !== original) throw new Error('The checkout changed during preparation. Try again.');
  const swaps = [];
  let merged = false;
  try {
    await execute('git', ['merge', '--ff-only', target], root);
    merged = true;
    for (const relative of ['node_modules', 'apps/user/node_modules', 'apps/user/dist']) {
      const live = path.join(root, relative), next = path.join(stage, relative);
      const backup = path.join(stage, 'backup-' + swaps.length);
      const entry = { live, next, backup, hadOld: false, installed: false };
      swaps.push(entry);
      try { await rename(live, backup); entry.hadOld = true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await rename(next, live); entry.installed = true;
    }
    const program = await refresh(root);
    await launch(root, program);
  } catch (error) {
    // Restore only the files this transaction moved; never discard user edits.
    for (const entry of swaps.reverse()) {
      if (entry.installed) await rename(entry.live, entry.next);
      if (entry.hadOld) await rename(entry.backup, entry.live);
    }
    if (merged) await execute('git', ['reset', '--keep', original], root);
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
}

async function findTools() {
  let node;
  for (const candidate of [process.env.npm_node_execpath, 'node', '/opt/homebrew/bin/node',
    '/usr/local/bin/node', process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs/node.exe')].filter(Boolean)) {
    try { node = await run(candidate, ['-p', 'process.execPath'], process.cwd()); break; } catch {}
  }
  if (!node) throw new Error('Node.js is required to update this app.');
  const candidates = [process.env.npm_execpath,
    path.join(path.dirname(node), 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(path.dirname(node), '../lib/node_modules/npm/bin/npm-cli.js')];
  for (const npm of candidates.filter(Boolean)) {
    if (path.basename(npm) !== 'npm-cli.js') continue;
    try { await fs.access(npm); return { node, npm }; } catch {}
  }
  throw new Error('Node.js and npm are required to update this app.');
}

async function startUpdate({ root, onProgress, onError, canRestart, onRestart }) {
  const tools = await findTools();
  const cache = path.join(root, CACHE);
  await fs.mkdir(cache, { recursive: true });
  await fs.rm(path.join(cache, 'result.json'), { force: true });
  const worker = path.join(cache, 'worker.cjs');
  await fs.copyFile(__filename, worker);
  const child = fork(worker, ['--worker', JSON.stringify({ root, parent: process.pid, ...tools })], {
    execPath: tools.node, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: nodeEnvironment(),
  });
  let handedOff = false, failed = false;
  const fail = error => { if (!failed && !handedOff) { failed = true; onError(error.message); } };
  child.on('error', fail);
  child.on('exit', code => { if (!handedOff && !failed) fail(new Error(`The updater stopped unexpectedly (${code}). Try again.`)); });
  child.on('message', message => {
    if (message.step) onProgress(message.step);
    if (message.error) fail(new Error(message.error));
    if (message.ready) {
      if (!canRestart()) { child.send({ cancel: true }); fail(new Error('Finish the current recording, approval or firmware update, then try again.')); }
      else child.send({ apply: true });
    }
    if (message.quit) {
      if (!canRestart()) {
        child.send({ cancel: true });
        fail(new Error('Finish the current recording, approval or firmware update, then try again.'));
        return;
      }
      handedOff = true; onProgress('restart'); child.disconnect(); child.unref(); onRestart();
    }
  });
}

async function worker(options) {
  const { root, parent } = options;
  let prepared, parentExited = false, disconnected = false, cancelled = false;
  process.once('disconnect', () => { disconnected = true; });
  process.on('message', message => { if (message.cancel) cancelled = true; });
  const send = message => { if (process.connected) process.send(message); };
  try {
    prepared = await prepare(root, { ...options, progress: step => send({ step }) });
    if (disconnected) { await fs.rm(prepared.stage, { recursive: true, force: true }); return; }
    const apply = await new Promise(resolve => {
      process.once('message', message => resolve(message.apply === true));
      process.once('disconnect', () => resolve(false));
      send({ ready: true });
    });
    if (!apply) { await fs.rm(prepared.stage, { recursive: true, force: true }); return; }
    if (await inspect(root) !== prepared.original) throw new Error('The checkout changed. Try again.');
    send({ quit: true });
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (cancelled) throw new Error('The update was postponed because the app became busy.');
      try { process.kill(parent, 0); } catch { parentExited = true; break; }
      if (Date.now() > deadline) throw new Error('The app did not close in time. Try again.');
      await sleep(250);
    }
    await applyPrepared(prepared);
  } catch (error) {
    const message = error.message || 'The update could not be completed.';
    await fs.writeFile(path.join(root, CACHE, 'update.log'), require('node:util').inspect(error, { depth: 4 }));
    await fs.writeFile(path.join(root, CACHE, 'result.json'), JSON.stringify({ error: message }));
    send({ error: message });
    if (parentExited) {
      try { await launchApp(root, await refreshLauncher(root)); } catch (failure) {
        await fs.writeFile(path.join(root, CACHE, 'failure.log'), `${message}\n${failure.stack}`);
        await showRecoveryError(root);
      }
    }
  }
}

async function readResult(root) {
  const file = path.join(root, CACHE, 'result.json');
  try { const result = JSON.parse(await fs.readFile(file, 'utf8')); await fs.unlink(file); return result; }
  catch { return null; }
}

module.exports = { inspect, prepare, applyPrepared, startUpdate, readResult };
if (process.argv[2] === '--worker') worker(JSON.parse(process.argv[3])).finally(() => {
  if (process.connected) process.disconnect();
});
