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

test('Windows uses the App name and recognizes autostart from the previous name', async (t) => {
  const appData = await profile(t);
  const appDir = path.join(appData, 'Checkout with spaces', 'apps', 'user');
  const electron = path.join(appDir, 'node_modules/electron/dist/electron.exe');
  const startup = path.join(appData, 'Microsoft/Windows/Start Menu/Programs/Startup');
  const previous = path.join(startup, 'AI Companion Kit.lnk');
  await fs.mkdir(startup, { recursive: true });
  await fs.writeFile(previous, electron);
  const commands = [];
  const launcher = createKitLauncher({ appData, appDir, electron, platform: 'win32',
    runCommand: async (command, args, { env }) => {
      commands.push({ command, args: env.AIC_KIT_ARGUMENTS });
      assert.equal(env.AIC_APP_LINK_NAME, 'AI Companion App.lnk');
      if (env.AIC_KIT_DESTINATION) {
        mkdirSync(path.dirname(env.AIC_KIT_DESTINATION), { recursive: true });
        writeFileSync(env.AIC_KIT_DESTINATION, env.AIC_KIT_EXECUTABLE);
      }
      return { stdout: 'starter' };
    },
  });
  assert.equal(launcher.status().openAtLogin, true);
  assert.equal(await launcher.createShortcut(), 'starter');
  assert.equal(await launcher.setOpenAtLogin(true), true);
  assert.equal(await fs.readFile(path.join(startup, 'AI Companion App.lnk'), 'utf8'), electron);
  assert.deepEqual(commands, [
    { command: 'powershell.exe', args: `"${appDir}" --source-kit` },
    { command: 'powershell.exe', args: `"${appDir}" --source-kit --hidden` },
  ]);
  assert.equal(await launcher.setOpenAtLogin(false), false);
  await assert.rejects(fs.stat(previous), { code: 'ENOENT' });
});

test('macOS registers the source launcher per user and preserves special characters', async (t) => {
  const home = await profile(t);
  const appDir = path.join(home, "Companion & friends' checkout", 'apps', 'user');
  const electron = path.join(appDir, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const launcher = createKitLauncher({ home, appDir, electron, platform: 'darwin' });
  const previousBundle = path.join(home, 'Applications', 'AI Companion Kit.app');
  const brand = path.resolve(appDir, '../../packages/brand');
  await fs.mkdir(previousBundle, { recursive: true });
  await fs.mkdir(brand, { recursive: true });
  await fs.writeFile(path.join(brand, 'kit.icns'), 'icon');
  const bundle = await launcher.createShortcut();
  assert.equal(path.basename(bundle), 'AI Companion App.app');
  assert.match(await fs.readFile(path.join(bundle, 'Contents', 'Info.plist'), 'utf8'), /<string>AI Companion App<\/string>/);
  await assert.rejects(fs.stat(previousBundle), { code: 'ENOENT' });
  assert.equal(await launcher.setOpenAtLogin(true), true);
  const file = path.join(home, 'Library/LaunchAgents/dev.ai-companion.kit.plist');
  const plist = await fs.readFile(file, 'utf8');
  assert.match(plist, /Companion &amp; friends' checkout/);
  assert.match(plist, /<string>--source-kit<\/string><string>--hidden<\/string>/);
  assert.equal(await launcher.setOpenAtLogin(false), false);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});
