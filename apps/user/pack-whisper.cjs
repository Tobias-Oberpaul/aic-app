'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Arch } = require('electron-builder');

const version = 'v1.8.7';
const revision = '48f628a84833905ee4a0658ee6d4a5c915ce1997';
const cache = path.resolve(__dirname, '../../tools/companion/.local', `whisper-${version}`);
const windowsArchive = {
  file: 'windows-x64.zip',
  url: `https://github.com/ggml-org/whisper.cpp/releases/download/${version}/whisper-bin-x64.zip`,
  sha256: 'd9627486e1c34a03745880485593473e047294260ce9a3cb0aa8deaf15b99af6',
};
const sourceArchive = {
  file: 'source.tar.gz',
  url: `https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/${revision}`,
  sha256: '17c4189d2ba98fedac681dc76944476217008f2c7268784bd519bf069ca37e3a',
};
const checksum = (data) => createHash('sha256').update(data).digest('hex');
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit', windowsHide: true });

async function archive({ file, url, sha256 }) {
  const cached = path.join(cache, file);
  const local = await fs.readFile(cached).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (local && checksum(local) === sha256) return cached;

  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Whisper build asset ${file}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (checksum(data) !== sha256) throw new Error(`Unexpected SHA-256 for Whisper build asset ${file}`);
  await fs.writeFile(cached, data);
  return cached;
}

async function provisionWhisper({ platform, architecture, destination }) {
  await fs.mkdir(cache, { recursive: true });
  const work = await fs.mkdtemp(path.join(cache, 'pack-'));
  try {
    const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
    const sourceZip = await archive(sourceArchive);
    run(tar, ['-xf', sourceZip, '-C', work]);
    const source = path.join(work, `whisper.cpp-${revision}`);

    let bin;
    let files;
    if (platform === 'win32') {
      if (architecture !== 'x64') throw new Error('The Windows Whisper runtime requires x64');
      run(tar, ['-xf', await archive(windowsArchive), '-C', work]);
      bin = path.join(work, 'Release');
      files = ['whisper-cli.exe', 'whisper-server.exe', 'ggml-base.dll', 'ggml-cpu.dll', 'ggml.dll', 'whisper.dll'];
    } else {
      const build = path.join(work, 'build');
      const cpu = architecture === 'arm64' ? 'arm64' : 'x86_64';
      run('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release',
        `-DCMAKE_OSX_ARCHITECTURES=${cpu}`, '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0',
        '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_METAL_EMBED_LIBRARY=ON',
        '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_EXAMPLES=ON', '-DWHISPER_BUILD_SERVER=ON']);
      run('cmake', ['--build', build, '--config', 'Release', '--parallel', '--target', 'whisper-cli', 'whisper-server']);
      bin = path.join(build, 'bin');
      files = ['whisper-cli', 'whisper-server'];
    }

    await fs.mkdir(destination, { recursive: true });
    for (const file of files) {
      const target = path.join(destination, file);
      await fs.copyFile(path.join(bin, file), target);
      if (platform === 'darwin') await fs.chmod(target, 0o755);
    }
    await fs.copyFile(path.join(source, 'LICENSE'), path.join(destination, 'LICENSE'));
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

module.exports = async ({ appOutDir, arch, electronPlatformName: platform, packager }) => {
  if (platform !== 'win32' && platform !== 'darwin') return;
  if (platform === 'darwin' && arch === Arch.universal) return;
  const resources = platform === 'darwin'
    ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(appOutDir, 'resources');
  await provisionWhisper({ platform, architecture: Arch[arch], destination: path.join(resources, 'whisper') });
};
module.exports.provisionWhisper = provisionWhisper;
module.exports.version = version;
