'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ensureKiroExtension, packVsix, findKiro } = require('./kiro-extension.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-kiro-ext-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('packs a VSIX with the manifest and the extension files', { skip: process.platform === 'win32' }, (t) => {
  const vsix = path.join(tempDir(t), 'x.vsix');
  const pkg = packVsix(vsix);
  const list = execFileSync('unzip', ['-Z1', vsix], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(list, ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/package.json', 'extension/extension.js']);
  execFileSync('unzip', ['-tq', vsix]);
  const manifest = execFileSync('unzip', ['-p', vsix, 'extension.vsixmanifest'], { encoding: 'utf8' });
  assert.match(manifest, new RegExp(`Id="${pkg.name}" Version="${pkg.version.replaceAll('.', '\\.')}" Publisher="${pkg.publisher}"`));
});

test('installs through the Kiro CLI only when the version is missing', async (t) => {
  const home = tempDir(t);
  const calls = [];
  const kiro = { executable: '/k/Kiro', cli: '/k/cli.js' };
  const runCommand = async (command, args, options) => { calls.push({ command, args, env: options.env }); };
  assert.equal(await ensureKiroExtension({ kiro, home, runCommand }), 'installed');
  assert.equal(calls[0].command, '/k/Kiro');
  assert.deepEqual([calls[0].args[0], calls[0].args[1], calls[0].args[3]], ['/k/cli.js', '--install-extension', '--force']);
  assert.equal(calls[0].env.ELECTRON_RUN_AS_NODE, '1');
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../tools/companion/kiro-voice-extension/package.json'), 'utf8'));
  fs.mkdirSync(path.join(home, '.kiro/extensions'), { recursive: true });
  fs.writeFileSync(path.join(home, '.kiro/extensions/extensions.json'),
    JSON.stringify([{ identifier: { id: `${pkg.publisher}.${pkg.name}` }, version: pkg.version }]));
  assert.equal(await ensureKiroExtension({ kiro, home, runCommand }), 'current');
  assert.equal(calls.length, 1);
  assert.equal(await ensureKiroExtension({ kiro: null, home, runCommand }), 'no-kiro');
});

test('finds Kiro per platform', () => {
  const macHome = '/h';
  const macApp = path.join(macHome, 'Applications', 'Kiro.app');
  const mac = findKiro({ platform: 'darwin', home: macHome, exists: p => p.startsWith(macApp + path.sep) });
  assert.deepEqual(mac, {
    executable: path.join(macApp, 'Contents', 'MacOS', 'Kiro'),
    cli: path.join(macApp, 'Contents', 'Resources', 'app', 'out', 'cli.js'),
  });
  const win = findKiro({ platform: 'win32', env: { LOCALAPPDATA: 'C:/L' }, exists: () => true });
  assert.equal(win.executable, path.join('C:/L', 'Programs/Kiro', 'Kiro.exe'));
  assert.equal(findKiro({ platform: 'linux', exists: () => true }), null);
});
