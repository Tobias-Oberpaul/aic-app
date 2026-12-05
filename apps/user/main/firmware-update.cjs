'use strict';
// Firmware update without a cable (protocol: firmware/main/ota.h).
// Bluetooth: image bytes on the update characteristic ([u32 offset][bytes],
// write without response). USB: base64 lines. The device acknowledges how much
// it has written; the host keeps at most WINDOW bytes in flight and resends
// from the last acknowledged offset when acknowledgements stop.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const WINDOW_BLE = 2 * 1024;
const BLE_BURST_BYTES = 512;
const BLE_PAUSE_MS = 40;         // leave time for other Bluetooth traffic
const WINDOW_USB = 1024;          // the device's USB receive buffer is 1 KB
const USB_CHUNK = 324;            // 432 base64 characters + CRC: the line stays under 512
const STALL_MS = 4000;
const READY_MS = 8000;
const DONE_MS = 30_000;
const MAX_SIZE = 3 * 1024 * 1024; // app slot size (firmware/partitions.csv)

// Checks before anything is sent: an ESP app image of a plausible size.
function checkImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64 * 1024) return 'file too small for a firmware image';
  if (buf.length > MAX_SIZE) return 'file larger than the app slot (3 MB)';
  if (buf[0] !== 0xe9) return 'not an ESP firmware image (.bin)';
  return null;
}

class FirmwareUpdate {
  constructor(dev, log) {
    this.dev = dev;
    this.log = log;
    this.state = { state: 'idle', pct: 0, error: null, transport: null };
    this.waitFor = null;         // { match, resolve, reject, timer }
    this.acked = 0;
    this.ackAt = 0;
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.dev.emit('change');
  }

  busy() { return this.state.state === 'running'; }

  // Device lines {"t":"ota", ...} (bridge.cjs routes them here).
  onMessage(msg) {
    if (typeof msg.o === 'number') {
      if (msg.o > this.acked) {
        this.acked = msg.o;
        this.ackAt = Date.now();
      } else if (msg.o === this.acked && this.sent > this.acked) {
        // The device is idle at this offset (it dropped a damaged piece): resend.
        this.sent = this.acked;
      }
    }
    if (this.waitFor && this.waitFor.match(msg)) {
      const w = this.waitFor;
      this.waitFor = null;
      clearTimeout(w.timer);
      if (msg.s === 'error') w.reject(new Error(msg.e || 'update failed on the device'));
      else w.resolve(msg);
    } else if (msg.s === 'error' && this.busy()) {
      this.failure = new Error(msg.e || 'update failed on the device');
    }
  }

  expect(match, ms, what) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waitFor = null; reject(new Error(what)); }, ms);
      this.waitFor = { match, resolve, reject, timer };
    });
  }

  async run(image) {
    if (this.busy()) throw new Error('an update is already running');
    const bad = checkImage(image);
    if (bad) throw new Error(bad);
    if (!this.dev.connected()) throw new Error('companion not connected');
    const stream = this.dev.stream;
    const ble = typeof stream.writeOta === 'function';
    this.failure = null;
    this.acked = 0;
    this.ackAt = Date.now();
    this.set({ state: 'running', pct: 0, error: null, transport: ble ? 'ble' : 'usb', size: image.length });
    const t0 = Date.now();
    try {
      const sha256 = crypto.createHash('sha256').update(image).digest('hex');
      const ready = this.expect((m) => m.t === 'ota' && (m.s === 'ready' || m.s === 'error'), READY_MS,
        'no answer: the firmware on the companion cannot update without a cable yet (flash once over USB)');
      this.dev.send({ t: 'ota_begin', size: image.length, sha256 });
      await ready;
      this.log(`firmware update: ${image.length} bytes over ${ble ? 'Bluetooth' : 'USB'}`);

      const chunk = ble ? Math.min(stream.otaChunk, BLE_BURST_BYTES) : USB_CHUNK;
      let burstBytes = 0;
      this.sent = 0;
      while (this.acked < image.length) {
        if (this.failure) throw this.failure;
        if (!this.dev.connected() || this.dev.stream !== stream) throw new Error('connection lost during the update');
        if (Date.now() - this.ackAt > STALL_MS) {
          this.sent = this.acked;                // go back to what the device has
          this.ackAt = Date.now();
        }
        const sent = this.sent;
        if (sent < image.length && sent - this.acked < (ble ? WINDOW_BLE : WINDOW_USB)) {
          const part = image.subarray(sent, Math.min(sent + chunk, image.length));
          if (ble) {
            if (burstBytes + part.length > BLE_BURST_BYTES) {
              await new Promise((resolve) => setTimeout(resolve, BLE_PAUSE_MS));
              burstBytes = 0;
              continue;  // recheck the link and acknowledged offset after the pause
            }
            await stream.writeOta(sent, part);
            burstBytes += part.length;
          } else {
            this.dev.send({ t: 'ota_data', o: sent, d: part.toString('base64'), c: zlib.crc32(part) });
            await new Promise((r) => setImmediate(r));
          }
          if (this.sent === sent) this.sent = sent + part.length;   // unless a resend reset it
        } else {
          await new Promise((r) => setTimeout(r, 15));
        }
        const pct = Math.floor((this.acked / image.length) * 99);
        if (pct !== this.state.pct) this.set({ pct });
      }
      const done = this.expect((m) => m.t === 'ota' && (m.s === 'done' || m.s === 'error'), DONE_MS,
        'the companion did not confirm the update');
      this.dev.send({ t: 'ota_end' });
      await done;
      const s = ((Date.now() - t0) / 1000).toFixed(1);
      this.log(`firmware update done in ${s} s, the companion restarts`);
      this.set({ state: 'done', pct: 100, seconds: +s });
    } catch (e) {
      try { this.dev.send({ t: 'ota_abort' }); } catch { /* gone */ }
      this.log(`firmware update failed: ${e.message}`);
      this.set({ state: 'error', error: e.message });
      throw e;
    }
  }
}

module.exports = { FirmwareUpdate, checkImage };
