'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { writeFileSync, mkdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createKitLauncher } = require('./kit-launcher.cjs');

async function profile(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-kit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Windows registers the installed Electron launcher and can undo autostart', async (t) => {
  const appData = await profile(t);
  const appDir = path.join(appData, 'Checkout with spaces', 'apps', 'user');
  const electron = path.join(appDir, 'node_modules/electron/dist/electron.exe');
  const commands = [];
  const launcher = createKitLauncher({ appData, appDir, electron, platform: 'win32',
    runCommand: async (command, args, { env }) => {
      commands.push({ command, args: env.AIC_KIT_ARGUMENTS });
      if (env.AIC_KIT_DESTINATION) {
        mkdirSync(path.dirname(env.AIC_KIT_DESTINATION), { recursive: true });
        writeFileSync(env.AIC_KIT_DESTINATION, env.AIC_KIT_EXECUTABLE);
      }
      return { stdout: 'starter' };
    },
  });
  assert.equal(await launcher.createShortcut(), 'starter');
  assert.equal(await launcher.setOpenAtLogin(true), true);
  assert.deepEqual(commands, [
    { command: 'powershell.exe', args: `"${appDir}" --source-kit` },
    { command: 'powershell.exe', args: `"${appDir}" --source-kit --hidden` },
  ]);
  assert.equal(await launcher.setOpenAtLogin(false), false);
});

test('macOS registers the source launcher per user and preserves special characters', async (t) => {
  const home = await profile(t);
  const appDir = path.join(home, "Companion & friends' checkout", 'apps', 'user');
  const electron = path.join(appDir, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const launcher = createKitLauncher({ home, appDir, electron, platform: 'darwin' });
  assert.equal(await launcher.setOpenAtLogin(true), true);
  const file = path.join(home, 'Library/LaunchAgents/dev.ai-companion.kit.plist');
  const plist = await fs.readFile(file, 'utf8');
  assert.match(plist, /Companion &amp; friends' checkout/);
  assert.match(plist, /<string>--source-kit<\/string><string>--hidden<\/string>/);
  assert.equal(await launcher.setOpenAtLogin(false), false);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});
