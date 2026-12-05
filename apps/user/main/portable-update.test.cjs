'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { stagePortableUpdate } = require('./portable-update.cjs');

test('staging leaves both launchers untouched and can be discarded without a restart', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-restart-test-'));
  const launcher = path.join(dir, 'current.exe');
  const permanentLauncher = path.join(dir, 'autostart.exe');
  t.after(async () => {
    await Promise.all([launcher, permanentLauncher].map((file) => fs.rm(file, { force: true })));
    await fs.rmdir(dir);
  });
  const current = Buffer.from('installed launcher');
  const update = Buffer.from('next launcher');
  await Promise.all([launcher, permanentLauncher].map((file) => fs.writeFile(file, current)));
  const staged = await stagePortableUpdate({
    offer: { version: '0.1.2', size: update.length, sha256: createHash('sha256').update(update).digest('hex') },
    launcher, permanentLauncher, userData: dir,
    fetcher: async () => new Response(update),
  });
  try {
    assert.deepEqual(await fs.readFile(launcher), current);
    assert.deepEqual(await fs.readFile(permanentLauncher), current);
    const files = await fs.readdir(dir);
    assert.equal(files.length, 4);
    assert(!files.some((name) => name.endsWith('.ready')));
  } finally {
    await staged.dispose();
  }
  assert.deepEqual((await fs.readdir(dir)).sort(), ['autostart.exe', 'current.exe']);
});
