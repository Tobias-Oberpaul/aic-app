'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function createStartup({ app, shell, platform, portableLauncher, macBundle, localAppData }) {
  const shortcut = portableLauncher && path.join(app.getPath('appData'),
    'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'AI Companion (portable).lnk');
  const permanentLauncher = shortcut && path.join(localAppData || app.getPath('appData'),
    'AI Companion', 'AI-Companion-Portable.exe');
  const initialized = path.join(app.getPath('userData'), 'startup-initialized');
  const sameWindowsPath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const loginArgs = platform === 'win32' ? { args: ['--hidden'] } : {};

  function status() {
    if (!shortcut) {
      const settings = app.getLoginItemSettings(loginArgs);
      return { openAtLogin: settings.openAtLogin, loginApprovalNeeded: settings.status === 'requires-approval' };
    }
    try {
      const { target } = shell.readShortcutLink(shortcut);
      return { openAtLogin: sameWindowsPath(target, portableLauncher) || sameWindowsPath(target, permanentLauncher) };
    } catch {
      return { openAtLogin: false };
    }
  }

  async function rememberChoice() {
    await fs.mkdir(path.dirname(initialized), { recursive: true });
    await fs.writeFile(initialized, '');
  }

  async function copyLauncher() {
    if (sameWindowsPath(portableLauncher, permanentLauncher)) return;
    await fs.mkdir(path.dirname(permanentLauncher), { recursive: true });
    const staged = `${permanentLauncher}.${randomUUID()}.tmp`;
    try {
      await fs.copyFile(portableLauncher, staged);
      // Publish a complete copy without replacing an executable already in use.
      await fs.link(staged, permanentLauncher).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    } finally {
      await fs.rm(staged, { force: true });
    }
  }

  async function setOpenAtLogin(on) {
    if (shortcut) {
      if (on) {
        await copyLauncher();
        const target = permanentLauncher;
        await fs.mkdir(path.dirname(shortcut), { recursive: true });
        if (!shell.writeShortcutLink(shortcut, 'create', { target, args: '--hidden', cwd: path.dirname(target) })) {
          throw new Error('Could not create the Windows Startup shortcut');
        }
      } else {
        await fs.rm(shortcut, { force: true });
      }
    } else {
      app.setLoginItemSettings({ openAtLogin: on, ...loginArgs });
    }
    await rememberChoice();
    return status().openAtLogin;
  }

  async function initialize() {
    if (!app.isPackaged) return;
    const macApplicationDirs = ['/Applications', path.join(app.getPath('home'), 'Applications')];
    const residentMacApp = platform === 'darwin' && macBundle && macApplicationDirs.includes(path.dirname(macBundle));
    if (!shortcut && !residentMacApp) return;
    const alreadyInitialized = await fs.stat(initialized).then(() => true, (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (alreadyInitialized) return;
    const current = status();
    if (current.openAtLogin || current.loginApprovalNeeded) {
      await rememberChoice();
      return;
    }
    await setOpenAtLogin(true);
  }

  return { initialize, status, setOpenAtLogin, permanentLauncher };
}

module.exports = { createStartup };
