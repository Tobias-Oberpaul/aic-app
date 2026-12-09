import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const appDir = path.join(root, 'apps/user');
const requireUser = createRequire(path.join(appDir, 'package.json'));
const args = process.argv.slice(2);
const launch = args.includes('--launch');
const valid = new Set(launch ? ['--launch', '--hidden', '--smoke'] : ['--autostart', '--no-autostart', '--skip-whisper']);

async function setup() {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run npm run app:setup from the repository folder.');
  const runNpm = (cwd, ...args) => execFileSync(process.execPath, [npm, ...args], { cwd, stdio: 'inherit' });
  runNpm(root, 'ci', '--include=dev');
  runNpm(appDir, 'ci', '--include=dev');
  runNpm(appDir, 'run', 'build');

  if (!args.includes('--skip-whisper')) {
    const { provisionWhisper, version } = requireUser('./provision-whisper.cjs');
    const destination = path.join(root, 'tools/companion/.local/kit-whisper');
    const stamp = path.join(destination, '.version');
    const expected = `${version} ${process.platform} ${process.arch}`;
    const current = await readFile(stamp, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const suffix = process.platform === 'win32' ? '.exe' : '';
    if (current !== expected || !['whisper-cli', 'whisper-server'].every(file =>
      existsSync(path.join(destination, file + suffix)))) {
      await provisionWhisper({ destination, platform: process.platform, architecture: process.arch });
      await writeFile(stamp, expected);
    }
  }
  const electron = requireUser('electron');
  const { createKitLauncher } = requireUser('./main/kit-launcher.cjs');
  const starter = createKitLauncher({ appDir, electron });
  const shortcut = await starter.createShortcut();
  const autostart = args.includes('--autostart') || (!args.includes('--no-autostart') && starter.status().openAtLogin);
  await starter.setOpenAtLogin(autostart);
  console.log(`AI Companion App: ${shortcut}\nStart: npm run app:launch`);
}

async function main() {
  if (args.some(arg => !valid.has(arg)) || (args.includes('--autostart') && args.includes('--no-autostart'))) {
    throw new Error(launch ? 'Usage: npm run app:launch -- [--hidden] [--smoke]'
      : 'Usage: npm run app:setup -- [--autostart | --no-autostart] [--skip-whisper]');
  }
  if (!(process.platform === 'win32' && process.arch === 'x64') &&
      !(process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch))) {
    throw new Error('The app supports Windows x64 and macOS on Intel or Apple Silicon.');
  }
  if (!launch) return setup();
  const { createKitLauncher } = requireUser('./main/kit-launcher.cjs');
  // macOS: start the named app bundle from setup so the Dock shows its name and icon.
  const electron = createKitLauncher({ appDir, electron: requireUser('electron') }).program();
  execFileSync(electron, [appDir, '--source-kit', ...args.filter(arg => arg !== '--launch')],
    { cwd: appDir, stdio: 'inherit' });
}

main().catch((error) => {
  console.error(`AI Companion App: ${error.message}`);
  process.exitCode = 1;
});
