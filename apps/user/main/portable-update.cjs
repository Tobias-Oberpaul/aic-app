'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { downloadWindows } = require('./releases.cjs');

async function stagePortableUpdate({ offer, launcher, permanentLauncher, userData, fetcher }) {
  const active = await fs.realpath(launcher);
  const targets = [active];
  if (permanentLauncher) {
    const permanent = await fs.realpath(permanentLauncher).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (permanent && permanent.toLowerCase() !== active.toLowerCase()) targets.push(permanent);
  }
  const token = randomUUID();
  const files = targets.map((target) => {
    if (path.extname(target).toLowerCase() !== '.exe') throw new Error('Invalid portable launcher');
    return { target, staged: `${target}.${token}.exe`, backup: `${target}.${token}.bak` };
  });
  const ready = path.join(userData, `portable-update-${token}.ready`);
  const errorFile = path.join(userData, 'portable-update-error.txt');
  const dispose = () => Promise.allSettled([...files.map(({ staged }) => fs.rm(staged, { force: true })),
    fs.rm(ready, { force: true })]);
  try {
    await downloadWindows(offer, files[0].staged, fetcher);
    for (const file of files.slice(1)) await fs.copyFile(files[0].staged, file.staged);
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    start: () => startPortableUpdate({ files, launcher: active, ready, errorFile, offer, dispose }),
    dispose,
  };
}

async function startPortableUpdate({ files, launcher, ready, errorFile, offer, dispose }) {
  let helper;
  try {
    await fs.rm(errorFile, { force: true });
    const script = await fs.readFile(path.join(__dirname, 'update-portable.ps1'), 'utf8');
    const config = { files, launcher, pid: process.pid, ready, error: errorFile,
      version: offer.version, sha256: offer.sha256 };
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
    const bootstrap = "Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$env:AIC_PORTABLE_SCRIPT -ErrorAction Stop";
    helper = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(bootstrap, 'utf16le').toString('base64')], {
      windowsHide: true,
      stdio: 'ignore',
      env: { ...env, AIC_PORTABLE_UPDATE: JSON.stringify(config), AIC_PORTABLE_SCRIPT: Buffer.from(script, 'utf16le').toString('base64') },
    });
    await new Promise((resolve, reject) => {
      helper.once('spawn', resolve);
      helper.once('error', reject);
    });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await fs.stat(ready).catch(() => null)) {
        helper.unref();
        return;
      }
      if ((helper.exitCode !== null && helper.exitCode !== 0) || await fs.stat(errorFile).catch(() => null)) break;
      await delay(250);
    }
    throw new Error(await fs.readFile(errorFile, 'utf8').catch(() => 'Windows update could not be prepared'));
  } catch (error) {
    if (helper && helper.exitCode === null) helper.kill();
    await dispose();
    throw error;
  }
}

module.exports = { stagePortableUpdate };
