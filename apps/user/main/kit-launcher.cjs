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
const shellArg = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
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

  async function createShortcut() {
    if (windows) return windowsLink('', false);
    const bundle = path.join(home, 'Applications', name + '.app');
    const previousBundle = path.join(home, 'Applications', previousName + '.app');
    if (!existsSync(bundle) && existsSync(previousBundle)) {
      await fs.rename(previousBundle, bundle);
    }
    const contents = path.join(bundle, 'Contents');
    const bin = path.join(contents, 'MacOS');
    const resources = path.join(contents, 'Resources');
    await fs.mkdir(bin, { recursive: true });
    await fs.mkdir(resources, { recursive: true });
    const command = [electron, ...args].map(shellArg).join(' ');
    await fs.writeFile(path.join(bin, 'launch'), `#!/bin/sh\nexec ${command} "$@"\n`);
    await fs.chmod(path.join(bin, 'launch'), 0o755);
    await fs.copyFile(path.join(brand, 'kit.icns'), path.join(resources, 'kit.icns'));
    await fs.writeFile(path.join(contents, 'Info.plist'), plist(
      '<key>CFBundleExecutable</key><string>launch</string>' +
      `<key>CFBundleIdentifier</key><string>${label}.launcher</string>` +
      `<key>CFBundleName</key><string>${name}</string>` +
      '<key>CFBundleVersion</key><string>1</string>' +
      '<key>CFBundleIconFile</key><string>kit.icns</string>' +
      '<key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>'));
    return bundle;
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
      const argumentsXml = [electron, ...args, '--hidden'].map(value => `<string>${xml(value)}</string>`).join('');
      await fs.mkdir(path.dirname(startupFile), { recursive: true });
      await fs.writeFile(startupFile, plist(
        `<key>Label</key><string>${label}</string><key>WorkingDirectory</key><string>${xml(appDir)}</string>` +
        `<key>ProgramArguments</key><array>${argumentsXml}</array><key>RunAtLoad</key><true/>`));
    }
    return status().openAtLogin;
  }

  return { createShortcut, status, setOpenAtLogin, initialize: async () => {} };
}

module.exports = { createKitLauncher };
