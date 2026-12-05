'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { openBluetooth } = require('./transports.cjs');

const SERVICE = 'f942a2c358ef47999df24459e7907d10';
const RX = 'f942a2c358ef47999df24459e7907d11';
const TX = 'f942a2c358ef47999df24459e7907d12';

function bluetooth(reads) {
  const calls = [];
  const receiver = {
    uuid: RX,
    async readAsync() {
      calls.push('read');
      const reply = reads.shift();
      if (reply instanceof Error) throw reply;
      return Buffer.from(reply);
    },
  };
  const transmitter = Object.assign(new EventEmitter(), {
    uuid: TX,
    async subscribeAsync() { calls.push('subscribe'); },
  });
  const peripheral = Object.assign(new EventEmitter(), {
    id: 'test',
    advertisement: { localName: 'AI Companion' },
    async connectAsync() { calls.push('connect'); },
    async pairAsync() { calls.push('pair'); },
    async disconnectAsync() { calls.push('disconnect'); },
    async discoverServicesAsync() {
      return [{ uuid: SERVICE, discoverCharacteristicsAsync: async () => [receiver, transmitter] }];
    },
  });
  const adapter = Object.assign(new EventEmitter(), {
    scanOptions: null,
    async waitForPoweredOnAsync() {},
    async startScanningAsync(services, duplicates) {
      this.scanOptions = [services, duplicates];
      this.emit('discover', peripheral);
    },
    async stopScanningAsync() {},
  });
  return { adapter, calls, peripheral, transmitter };
}

test('Windows uses the existing bond and removes listeners on disconnect', async () => {
  const { adapter, calls, peripheral, transmitter } = bluetooth(['AIC1']);
  const stream = await openBluetooth(null, () => {}, { adapter, platform: 'win32' });
  assert.deepEqual(adapter.scanOptions, [[], true]);
  assert.deepEqual(calls, ['connect', 'read', 'subscribe']);
  peripheral.emit('disconnect');
  assert.equal(stream.closed, true);
  assert.equal(transmitter.listenerCount('data'), 0);
});

test('Windows requests pairing after a GATT access error', async () => {
  const { adapter, calls } = bluetooth([new Error('Access denied while reading characteristic'), 'AIC1']);
  const stream = await openBluetooth(null, () => {}, { adapter, platform: 'win32' });
  assert.deepEqual(calls, ['connect', 'read', 'pair', 'read', 'subscribe']);
  stream.close();
});

test('Windows retries a failed connection without pairing an unreachable device', async () => {
  const { adapter, calls } = bluetooth([new Error('Device is unreachable')]);
  await assert.rejects(openBluetooth(null, () => {}, { adapter, platform: 'win32' }), /unreachable/);
  assert.deepEqual(calls, ['connect', 'read', 'disconnect']);
});

test('macOS uses service filtering and delegates pairing to the secured read', async () => {
  const { adapter, calls } = bluetooth(['AIC1']);
  const stream = await openBluetooth(null, () => {}, { adapter, platform: 'darwin' });
  assert.deepEqual(adapter.scanOptions, [[SERVICE], false]);
  assert.deepEqual(calls, ['connect', 'read', 'subscribe']);
  stream.close();
});

test('an unexpected identity never opens a stream or requests pairing', async () => {
  const { adapter, calls } = bluetooth(['other']);
  await assert.rejects(openBluetooth(null, () => {}, { adapter, platform: 'win32' }), /unexpected/);
  assert.deepEqual(calls, ['connect', 'read', 'disconnect']);
});
