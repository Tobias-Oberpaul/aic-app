'use strict';
// Packs the AI Companion Voice extension (tools/companion/kiro-voice-extension) as a VSIX and
// installs it into the Kiro IDE through Kiro's own CLI. Kiro has no public API for putting a
// prompt into its chat; the extension calls Kiro's chat command from inside the IDE.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const SOURCE = path.resolve(__dirname, '../../../tools/companion/kiro-voice-extension');
const FILES = ['package.json', 'extension.js'];

// Minimal ZIP writer (stored, no compression): enough for a VSIX of two small files.
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const file = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0x21, 12);                       // 1980-01-01, a valid DOS date
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    centrals.push(central, file);
    offset += local.length + file.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const xml = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function manifest(source = SOURCE) {
  return JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
}

function packVsix(destination, source = SOURCE) {
  const pkg = manifest(source);
  const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}"/>
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}"/></Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>
`;
  const types = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`;
  fs.writeFileSync(destination, zip([
    { name: '[Content_Types].xml', data: Buffer.from(types) },
    { name: 'extension.vsixmanifest', data: Buffer.from(vsixManifest) },
    ...FILES.map(file => ({ name: 'extension/' + file, data: fs.readFileSync(path.join(source, file)) })),
  ]));
  return pkg;
}

// Kiro's bundled CLI entry: Electron in Node mode with out/cli.js, like bin/code does.
function findKiro({ platform = process.platform, home = os.homedir(), env = process.env, exists = fs.existsSync } = {}) {
  const apps = platform === 'darwin'
    ? ['/Applications/Kiro.app', path.join(home, 'Applications/Kiro.app')].map(app => ({
      executable: path.join(app, 'Contents/MacOS/Kiro'), cli: path.join(app, 'Contents/Resources/app/out/cli.js') }))
    : platform === 'win32'
      ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs/Kiro'), env.ProgramFiles && path.join(env.ProgramFiles, 'Kiro')]
        .filter(Boolean).map(dir => ({ executable: path.join(dir, 'Kiro.exe'), cli: path.join(dir, 'resources/app/out/cli.js') }))
      : [];
  return apps.find(app => exists(app.executable) && exists(app.cli)) ?? null;
}

function installedVersion(home = os.homedir(), pkg = manifest()) {
  const id = `${pkg.publisher}.${pkg.name}`.toLowerCase();
  try {
    const list = JSON.parse(fs.readFileSync(path.join(home, '.kiro/extensions/extensions.json'), 'utf8'));
    return list.find(entry => entry?.identifier?.id?.toLowerCase() === id)?.version ?? null;
  } catch {
    return null;
  }
}

// Installs or updates the extension. Returns 'current', 'installed' or 'no-kiro'.
async function ensureKiroExtension({ log = () => {}, kiro = findKiro(), home = os.homedir(), runCommand = run } = {}) {
  if (!kiro) return 'no-kiro';
  const pkg = manifest();
  if (installedVersion(home, pkg) === pkg.version) return 'current';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-kiro-'));
  try {
    const vsix = path.join(dir, `${pkg.name}-${pkg.version}.vsix`);
    packVsix(vsix);
    await runCommand(kiro.executable, [kiro.cli, '--install-extension', vsix, '--force'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VSCODE_IPC_HOOK_CLI: '' },
      timeout: 60_000, windowsHide: true,
    });
    log(`Kiro: installed AI Companion Voice ${pkg.version}; reload open Kiro windows once`);
    return 'installed';
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { ensureKiroExtension, packVsix, findKiro, installedVersion, zip };
