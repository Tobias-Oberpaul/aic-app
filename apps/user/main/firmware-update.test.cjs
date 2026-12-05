'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { FirmwareUpdate } = require('./firmware-update.cjs');

const image = Buffer.alloc(64 * 1024, 0xe9);

function fakeDevice(ble) {
  const writes = [];
  const commands = [];
  const stream = ble ? { otaChunk: 244, async writeOta(offset, bytes) { receive(offset, bytes); } } : {};
  const device = Object.assign(new EventEmitter(), {
    stream,
    connected() { return this.stream !== null; },
    send(msg) {
      commands.push(msg.t);
      if (msg.t === 'ota_begin') update.onMessage({ t: 'ota', s: 'ready' });
      if (msg.t === 'ota_data') receive(msg.o, Buffer.from(msg.d, 'base64'));
      if (msg.t === 'ota_end') update.onMessage({ t: 'ota', s: 'done' });
    },
  });
  const update = new FirmwareUpdate(device, () => {});
  function receive(offset, bytes) {
    writes.push({ at: Date.now(), offset, bytes });
    update.onMessage({ t: 'ota', o: offset + bytes.length });
  }
  return { device, update, writes, commands };
}

test('Bluetooth limits firmware bursts and waits between them', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { update, writes } = fakeDevice(true);
  const run = update.run(image);
  await nextTurn();
  for (let i = 0; update.busy() && i < 200; i++) {
    t.mock.timers.tick(40);
    await nextTurn();
  }
  assert.equal(update.state.state, 'done');
  await run;
  assert.deepEqual(Buffer.concat(writes.map((w) => w.bytes)), image);
  let burst = 0;
  for (const [i, write] of writes.entries()) {
    const previous = writes[i - 1];
    assert.equal(write.offset, previous ? previous.offset + previous.bytes.length : 0);
    if (previous && write.at !== previous.at) {
      assert.ok(write.at - previous.at >= 40);
      burst = 0;
    }
    burst += write.bytes.length;
    assert.ok(burst <= 512);
  }
});

test('Bluetooth checks the connection again after a pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { device, update, writes, commands } = fakeDevice(true);
  const failure = assert.rejects(update.run(image), /connection lost/);
  await nextTurn();
  assert.equal(writes.length, 2);
  device.stream = null;
  t.mock.timers.tick(40);
  await failure;
  assert.equal(writes.length, 2);
  assert.deepEqual(commands, ['ota_begin', 'ota_abort']);
});

test('USB sends the full image without a Bluetooth pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { update, writes } = fakeDevice(false);
  await update.run(image);
  assert.equal(update.state.transport, 'usb');
  assert.equal(update.state.seconds, 0);
  assert.ok(writes.every((w) => w.bytes.length <= 324));
  assert.deepEqual(Buffer.concat(writes.map((w) => w.bytes)), image);
});
