'use strict';

const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { execFile } = require('node:child_process');
const { homedir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const name = 'AI Companion App';
const previousName = 'AI Companion Kit';
const label = 'dev.ai-companion.kit';
const xml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const plist = (entries) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${entries}</dict></plist>
`;

function createKitLauncher({ appDir, electron, platform = process.platform, home = homedir(),
  appData = process.env.APPDATA, runCommand = run }) {
  const windows = platform === 'win32';
  const brand = path.resolve(appDir, '../../packages/brand');
  const args = [appDir, '--source-kit'];
  const startupFile = windows
    ? path.join(appData, 'Microsoft/Windows/Start Menu/Programs/Startup', name + '.lnk')
    : path.join(home, 'Library/LaunchAgents', label + '.plist');
  const previousStartup = windows ? path.join(path.dirname(startupFile), previousName + '.lnk') : null;

  async function windowsLink(link, hidden) {
    const script = `
      $destination = $env:AIC_KIT_DESTINATION
      if (!$destination) {
        $destination = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) $env:AIC_APP_LINK_NAME
      }
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
      $shell = New-Object -ComObject WScript.Shell
      $shortcut = $shell.CreateShortcut($destination)
      $shortcut.TargetPath = $env:AIC_KIT_EXECUTABLE
      $shortcut.Arguments = $env:AIC_KIT_ARGUMENTS
      $shortcut.WorkingDirectory = $env:AIC_KIT_DIRECTORY
      $shortcut.IconLocation = $env:AIC_KIT_ICON + ',0'
      $shortcut.Save()
      $previous = Join-Path ([IO.Path]::GetDirectoryName($destination)) $env:AIC_APP_PREVIOUS_LINK
      if ((Test-Path -LiteralPath $previous -PathType Leaf) -and
          ($shell.CreateShortcut($previous).Arguments -match '(?:^|\\s)--source-kit(?:\\s|$)')) {
        Remove-Item -LiteralPath $previous -ErrorAction Stop
      }
      Write-Output $destination
    `;
    const { stdout } = await runCommand('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        windowsHide: true,
        env: {
          ...process.env,
          AIC_APP_LINK_NAME: name + '.lnk',
          AIC_APP_PREVIOUS_LINK: previousName + '.lnk',
          AIC_KIT_DESTINATION: link,
          AIC_KIT_EXECUTABLE: electron,
          AIC_KIT_ARGUMENTS: `"${appDir}" --source-kit${hidden ? ' --hidden' : ''}`,
          AIC_KIT_DIRECTORY: appDir,
          AIC_KIT_ICON: path.join(brand, 'kit.ico'),
        },
      });
    return stdout.trim();
  }

  const bundle = path.join(home, 'Applications', name + '.app');
  const bundleExecutable = path.join(bundle, 'Contents/MacOS', path.basename(electron));
  // macOS names the Dock entry and grants Bluetooth, microphone and automation per app bundle.
  // The starter is therefore a copy of Electron.app with our name, icon and identifier that
  // loads the checkout through Resources/app, instead of a script that starts "Electron".
  async function createMacBundle() {
    const previousBundle = path.join(home, 'Applications', previousName + '.app');
    await fs.rm(previousBundle, { recursive: true, force: true });
    const source = path.resolve(electron, '../../..');
    const next = bundle + '.new';
    await fs.rm(next, { recursive: true, force: true });
    await fs.mkdir(path.dirname(bundle), { recursive: true });
    // APFS clone first (no extra disk space), plain copy elsewhere.
    await runCommand('cp', ['-cR', source, next]).catch(() => runCommand('cp', ['-R', source, next]));
    const contents = path.join(next, 'Contents');
    const resources = path.join(contents, 'Resources');
    const app = path.join(resources, 'app');
    const own = JSON.parse(await fs.readFile(path.join(appDir, 'package.json'), 'utf8'));
    await fs.mkdir(app, { recursive: true });
    await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({
      name: own.name, productName: own.productName, version: own.version, private: true, main: 'main.cjs',
    }, null, 2) + '\n');
    await fs.writeFile(path.join(app, 'main.cjs'),
      `'use strict';\nrequire(${JSON.stringify(path.join(appDir, 'main', 'main.cjs'))});\n`);
    await fs.copyFile(path.join(brand, 'kit.icns'), path.join(resources, 'kit.icns'));
    const info = path.join(contents, 'Info.plist');
    for (const [key, value] of [
      ['CFBundleName', name], ['CFBundleDisplayName', name],
      ['CFBundleIdentifier', label + '.app'], ['CFBundleIconFile', 'kit.icns'],
      ['CFBundleShortVersionString', own.version], ['CFBundleVersion', own.version],
      ['LSApplicationCategoryType', 'public.app-category.utilities'],
      ['NSMicrophoneUsageDescription', 'Voice prompts for your agents are recorded only while you hold the button.'],
      ['NSBluetoothAlwaysUsageDescription', 'Connects to your AI Companion over Bluetooth.'],
      ['NSAppleEventsUsageDescription', 'Sends your voice prompts to the open agent chat.'],
    ]) await runCommand('plutil', ['-replace', key, '-string', value, info]);
    // The copy changed, so its ad-hoc signature has to be renewed.
    await runCommand('codesign', ['--force', '--deep', '--sign', '-', next]);
    await fs.rm(bundle, { recursive: true, force: true });
    await fs.rename(next, bundle);
    return bundle;
  }
  async function createShortcut() {
    if (windows) return windowsLink('', false);
    return createMacBundle();
  }
  // Program that runs the app: on macOS the named bundle once setup created it.
  function program() {
    return !windows && existsSync(bundleExecutable) ? bundleExecutable : electron;
  }

  function status() {
    return { openAtLogin: existsSync(startupFile) || Boolean(previousStartup && existsSync(previousStartup)) };
  }

  async function setOpenAtLogin(on) {
    if (!on) {
      await fs.rm(startupFile, { force: true });
      if (previousStartup) await fs.rm(previousStartup, { force: true });
    }
    else if (windows) await windowsLink(startupFile, true);
    else {
      const argumentsXml = [program(), ...args, '--hidden'].map(value => `<string>${xml(value)}</string>`).join('');
      await fs.mkdir(path.dirname(startupFile), { recursive: true });
      await fs.writeFile(startupFile, plist(
        `<key>Label</key><string>${label}</string><key>WorkingDirectory</key><string>${xml(appDir)}</string>` +
        `<key>ProgramArguments</key><array>${argumentsXml}</array><key>RunAtLoad</key><true/>`));
    }
    return status().openAtLogin;
  }

  return { createShortcut, status, setOpenAtLogin, program };
}

module.exports = { createKitLauncher };
