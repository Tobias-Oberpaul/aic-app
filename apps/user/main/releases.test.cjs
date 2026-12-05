'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { BOARD, parseFeed, appUpdate, firmwareUpdate, fetchFeed, downloadFirmware, downloadWindows, testFirmwareUpdate } = require('./releases.cjs');

const image = Buffer.alloc(64 * 1024);
image[0] = 0xe9;
image.writeUInt16LE(9, 12);
image.writeUInt32LE(0xabcd5432, 32);
image.write('0.2.10', 48);
image.write('ai_companion', 80);

const manifest = {
  schema: 1,
  version: '0.2.10',
  app: ['win32-x64', 'darwin-arm64', 'darwin-x64'],
  firmware: { board: BOARD, size: image.length, sha256: createHash('sha256').update(image).digest('hex') },
};
const feed = parseFeed(manifest);

test('only newer stable releases with a package for this platform are offered', () => {
  assert.match(appUpdate(feed, '0.2.9', 'win32', 'x64').url, /\/v0\.2\.10\/AI-Companion-Portable\.exe$/);
  assert.match(appUpdate(feed, '0.2.9', 'darwin', 'arm64').url, /mac-arm64\.dmg$/);
  assert.match(appUpdate(feed, '0.2.9', 'darwin', 'x64').url, /mac-x64\.dmg$/);
  assert.equal(appUpdate(feed, '0.2.9', 'win32', 'arm64'), null);
  assert.equal(appUpdate(feed, '0.2.10', 'win32', 'x64'), null);
  assert.equal(appUpdate(feed, '0.3.0', 'win32', 'x64'), null);
  assert.throws(() => parseFeed({ ...manifest, version: '0.3.0-beta.1' }));
});

test('firmware update requires the supported board, a connected device and OTA', () => {
  const health = { connected: true, ota: true, board: BOARD, fw: '0.2.9' };
  assert.equal(firmwareUpdate(feed, health).version, '0.2.10');
  for (const change of [{ connected: false }, { ota: false }, { board: 'other' }, { fw: 'abcd123-dirty' }, { fw: '0.2.10' }]) {
    assert.equal(firmwareUpdate(feed, { ...health, ...change }), null);
  }
});

test('missing stable release is distinct from a failed check', async () => {
  assert.equal(await fetchFeed(async () => new Response(null, { status: 404 })), null);
  await assert.rejects(() => fetchFeed(async () => new Response(null, { status: 500 })), /HTTP 500/);
  assert.deepEqual(await fetchFeed(async () => Response.json(manifest)), feed);
  await assert.rejects(() => fetchFeed(async () => new Response(' '.repeat(17_000))), /exceeds/);
});

test('bundled firmware can upgrade the known OTA baseline without a published release', () => {
  const legacy = { connected: true, ota: false, board: BOARD, fw: 'bb14830-dirty', proto: 2 };
  assert.deepEqual(testFirmwareUpdate('0.1.1', legacy), { version: '0.1.1', source: 'bundled' });
  assert.equal(testFirmwareUpdate('0.1.1', { ...legacy, fw: '123abcd-dirty' }), null);
  assert.equal(testFirmwareUpdate('0.1.1', { ...legacy, board: 'other' }), null);
  assert.equal(testFirmwareUpdate('0.1.1', { ...legacy, fw: '0.1.1', ota: true }), null);
  assert.equal(testFirmwareUpdate('0.1.1', { ...legacy, fw: '0.1.2', ota: true }), null);
});

test('firmware download checks the bounded response, checksum and embedded version', async () => {
  const offer = { ...feed.firmware, version: feed.version };
  assert.deepEqual(await downloadFirmware(offer, async () => new Response(image)), image);
  await assert.rejects(() => downloadFirmware(offer, async () => new Response(Buffer.alloc(image.length + 1))), /exceeds/);
  await assert.rejects(() => downloadFirmware(offer, async () => new Response(Buffer.alloc(image.length))), /does not match/);
  await assert.rejects(() => downloadFirmware({ ...offer, version: '0.3.0' }, async () => new Response(image)), /does not match/);
});

test('Windows release downloads stream to disk and reject incorrect size or hash', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aic-update-test-'));
  for (const name of ['valid.exe', 'too-large.exe', 'bad-hash.exe']) {
    t.after(() => fs.rm(path.join(dir, name), { force: true }));
  }
  t.after(() => fs.rmdir(dir));
  const bytes = Buffer.alloc(1024 * 1024, 17);
  const windows = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  assert.throws(() => parseFeed({ ...manifest, windows: { ...windows, size: 12 } }));
  const offer = appUpdate(parseFeed({ ...manifest, windows }), '0.2.9', 'win32', 'x64');
  await downloadWindows(offer, path.join(dir, 'valid.exe'), async () => new Response(bytes));
  assert.deepEqual(await fs.readFile(path.join(dir, 'valid.exe')), bytes);
  await assert.rejects(() => downloadWindows(offer, path.join(dir, 'too-large.exe'),
    async () => new Response(Buffer.alloc(bytes.length + 1))), /exceeds/);
  await assert.rejects(() => downloadWindows(offer, path.join(dir, 'bad-hash.exe'),
    async () => new Response(Buffer.alloc(bytes.length))), /does not match/);
});
