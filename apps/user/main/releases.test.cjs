'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { BOARD, parseFeed, firmwareUpdate, fetchFeed, checkAppRevision, downloadFirmware } = require('./releases.cjs');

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

test('accepts firmware-only and historical manifests and rejects preview versions', () => {
  assert.deepEqual(parseFeed({ ...manifest, app: [] }), feed);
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

test('offers an app update only when public main is ahead of the installed build', async () => {
  const revision = 'a'.repeat(40);
  const compare = (status) => checkAppRevision(revision, async (url) => {
    assert.equal(new URL(url).pathname, `/repos/Tobias-Oberpaul/aic-app/compare/${revision}...main`);
    return Response.json({ status });
  });
  assert.equal(await compare('ahead'), 'available');
  assert.equal(await compare('identical'), 'current');
  assert.equal(await compare('behind'), 'custom');
  assert.equal(await compare('diverged'), 'custom');
  assert.equal(await checkAppRevision(revision, async () => new Response(null, { status: 404 })), 'unknown');
  assert.equal(await checkAppRevision(null, () => assert.fail('Source archives have no revision to check')), 'unknown');
  await assert.rejects(() => checkAppRevision(revision, async () => new Response(null, { status: 403 })), /HTTP 403/);
});

test('firmware download checks the bounded response, checksum and embedded version', async () => {
  const offer = { ...feed.firmware, version: feed.version };
  assert.deepEqual(await downloadFirmware(offer, async () => new Response(image)), image);
  await assert.rejects(() => downloadFirmware(offer, async () => new Response(Buffer.alloc(image.length + 1))), /exceeds/);
  await assert.rejects(() => downloadFirmware(offer, async () => new Response(Buffer.alloc(image.length))), /does not match/);
  await assert.rejects(() => downloadFirmware({ ...offer, version: '0.3.0' }, async () => new Response(image)), /does not match/);
});
