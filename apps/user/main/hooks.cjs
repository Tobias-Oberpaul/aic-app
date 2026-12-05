'use strict';
// Agent hooks for every project (Kiro: ~/.kiro/hooks/ai-companion.json), as
// `tools/fw.sh hooks install` does. hook.py and policy.json are copied next to the
// app data; the policy is edited there (Agents page) and survives reinstalls.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { app } = require('electron');

const KIRO_HOOK = path.join(os.homedir(), '.kiro', 'hooks', 'ai-companion.json');
// Same folder as `tools/fw.sh service|hooks install` on macOS.
const dataDir = () => path.join(app.getPath('appData'), 'ai-companion');
const sourceDir = () => (app.isPackaged
  ? path.join(__dirname, '../dist/companion')
  : path.resolve(__dirname, '../../../tools/companion'));

const SCOPES = ['risky', 'all', 'off'];
// tool names that may change files or run commands (PreToolUse matcher, as in fw.sh)
const PRETOOL_MATCHER = '^(execute_bash|execute_pwsh|executeBash|shell|bash|delete_file|deleteFile|fs_write|fsWrite|fs_append|fsAppend|str_replace|strReplace|smart_relocate)$';

const exists = (p) => fs.access(p).then(() => true, () => false);
const quote = (p) => `"${p}"`;

function run(executable, args) {
  return new Promise((resolve) => {
    execFile(executable, args, { timeout: 3500, windowsHide: true }, (err, stdout) => {
      resolve(err ? '' : stdout.trim());
    });
  });
}

async function findPython() {
  const script = 'import json,sys; print(json.dumps([sys.executable,sys.version.split()[0],sys.version_info.major]))';
  const env = process.env;
  const windows = process.platform === 'win32';
  const candidates = windows ? [
    env.IDF_PYTHON_ENV_PATH && path.join(env.IDF_PYTHON_ENV_PATH, 'Scripts', 'python.exe'),
    ...(await run('where.exe', ['python.exe'])).split(/\r?\n/).filter((p) => p && !/[\\/]WindowsApps[\\/]/i.test(p)),
    'py.exe',
    path.join(env.IDF_TOOLS_PATH || path.join(env.SystemDrive || 'C:', 'Espressif', 'tools'), 'python', 'python.exe'),
  ] : ['python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'];
  for (const candidate of new Set(candidates.filter(Boolean))) {
    const args = candidate === 'py.exe' ? ['-3', '-c', script] : ['-c', script];
    try {
      const [executable, version, major] = JSON.parse(await run(candidate, args));
      if (major === 3 && path.isAbsolute(executable) && await exists(executable)) {
        return { executable, version: `Python ${version}` };
      }
    } catch { /* try the next installation */ }
  }
  return null;
}

function hookFile(hookPy, python) {
  const cmd = `${quote(python.executable)} ${quote(hookPy)} --agent kiro`;
  return {
    version: 'v1',
    hooks: [
      {
        name: 'AI Companion: approvals',
        description: "Kiro's approval prompts go to the AI Companion (swipe right = allow). No companion or no decision: the normal prompt.",
        trigger: 'PermissionRequest',
        action: { type: 'command', command: `${cmd} --event permission`, timeout: 120 },
      },
      {
        name: 'AI Companion: risky commands',
        description: 'Risky shell commands / file changes (policy.json always_ask) are confirmed on the AI Companion before they run.',
        trigger: 'PreToolUse',
        matcher: PRETOOL_MATCHER,
        action: { type: 'command', command: `${cmd} --event pretool`, timeout: 120 },
      },
      { name: 'AI Companion: agent working', trigger: 'UserPromptSubmit', action: { type: 'command', command: `${cmd} --event prompt`, timeout: 5 } },
      { name: 'AI Companion: agent done', trigger: 'Stop', action: { type: 'command', command: `${cmd} --event stop`, timeout: 5 } },
    ],
  };
}

async function status() {
  const installed = await exists(KIRO_HOOK);
  let outdated = false;
  if (installed) {
    const [a, b] = await Promise.all([
      fs.readFile(path.join(dataDir(), 'hook.py'), 'utf8').catch(() => ''),
      fs.readFile(path.join(sourceDir(), 'hook.py'), 'utf8').catch(() => ''),
    ]);
    outdated = a !== b;
  }
  return { installed, outdated, file: KIRO_HOOK, python: (await findPython())?.version ?? null };
}

async function install() {
  const python = await findPython();
  if (!python) throw new Error('Python 3 executable not found');
  const dir = dataDir();
  const script = await fs.readFile(path.join(sourceDir(), 'hook.py'));
  const defaults = await fs.readFile(path.join(sourceDir(), 'policy.json'));
  await fs.mkdir(dir, { recursive: true });
  await fs.mkdir(path.dirname(KIRO_HOOK), { recursive: true });
  await fs.writeFile(path.join(dir, 'hook.py'), script);
  if (!await exists(path.join(dir, 'policy.json'))) {
    await fs.writeFile(path.join(dir, 'policy.json'), defaults);
  }
  await fs.writeFile(KIRO_HOOK, `${JSON.stringify(hookFile(path.join(dir, 'hook.py'), python), null, 2)}\n`);
  return status();
}

async function uninstall() {
  await fs.rm(KIRO_HOOK, { force: true });
  await fs.rm(path.join(dataDir(), 'hook.py'), { force: true });
  return status();
}

async function readPolicy() {
  for (const dir of [dataDir(), sourceDir()]) {
    try { return JSON.parse(await fs.readFile(path.join(dir, 'policy.json'), 'utf8')); } catch { /* next */ }
  }
  return { pretool_scope: 'risky', timeout_seconds: 100, always_ask: [] };
}

// Validates and stores the editable part; comments in the file stay as they are.
async function writePolicy(next) {
  const errors = [];
  if (!SCOPES.includes(next.pretool_scope)) errors.push('pretool_scope');
  const timeout = Number(next.timeout_seconds);
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600) errors.push('timeout_seconds');
  const patterns = Array.isArray(next.always_ask) ? next.always_ask.map(String).map((s) => s.trim()).filter(Boolean) : null;
  if (!patterns) errors.push('always_ask');
  const invalid = (patterns || []).filter((p) => { try { new RegExp(p, 'i'); return false; } catch { return true; } });
  if (invalid.length) return { ok: false, invalid };
  if (errors.length) return { ok: false, errors };
  const policy = { ...await readPolicy(), pretool_scope: next.pretool_scope, timeout_seconds: timeout, always_ask: patterns };
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.writeFile(path.join(dataDir(), 'policy.json'), `${JSON.stringify(policy, null, 2)}\n`);
  return { ok: true, policy };
}

module.exports = { status, install, uninstall, readPolicy, writePolicy };
