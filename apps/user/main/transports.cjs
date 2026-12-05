'use strict';
// Byte streams to the companion: USB serial and Bluetooth LE. Both look the same
// to the bridge: { port, write(buf), close(), on('data'), on('close') }.
// Same behaviour as tools/companion/bridge.py and bluetooth_stream.py.
const { EventEmitter } = require('node:events');
const { SerialPort } = require('serialport');

const ESPRESSIF_VID = '303a';          // USB-Serial/JTAG of the ESP32-S3
// Authenticated GATT service of the companion (firmware/main/agent_ble.c)
const BLE_SERVICE = 'f942a2c358ef47999df24459e7907d10';
const BLE_RX = 'f942a2c358ef47999df24459e7907d11';   // write; read returns "AIC1"
const BLE_TX = 'f942a2c358ef47999df24459e7907d12';   // notify
const BLE_OTA = 'f942a2c358ef47999df24459e7907d13';  // firmware update data (firmware/main/ota.h)
const BLE_SCAN_MS = 4000;
const BLE_PAIRING_MS = 55_000;         // time to respond to an OS pairing dialog
const BLE_WINDOWS_LINK_MS = 10_000;
const BLE_CHUNK = 20;                  // ATT guarantees 20 bytes before MTU negotiation

class Stream extends EventEmitter {
  constructor(port) { super(); this.port = port; this.closed = false; }
  _closed() { if (!this.closed) { this.closed = true; this.emit('close'); } }
}

// ---- USB serial ----------------------------------------------------------------

// The companion's USB port (Espressif VID). macOS lists /dev/tty.*; open the
// call-out device /dev/cu.* instead, which does not wait for carrier detect.
async function findSerial(ignored) {
  const paths = (await SerialPort.list())
    .filter((p) => (p.vendorId || '').toLowerCase() === ESPRESSIF_VID)
    .map((p) => (process.platform === 'darwin' ? p.path.replace(/^\/dev\/tty\./, '/dev/cu.') : p.path))
    .filter((p) => !ignored.has(p))
    .sort();
  return paths[0] ?? null;
}

async function openSerial(path) {
  const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
  await new Promise((res, rej) => port.open((e) => (e ? rej(e) : res())));
  // USB-Serial/JTAG resets the ESP32-S3 while RTS is asserted and DTR is not.
  // Go from "both asserted" (after open) via DTR only to none, never through RTS only.
  const set = (flags) => new Promise((res) => port.set(flags, () => res()));
  await set({ dtr: true, rts: false });
  await set({ dtr: false, rts: false });
  const s = new Stream(path);
  port.on('data', (d) => s.emit('data', d));
  port.on('close', () => s._closed());
  port.on('error', (e) => s.emit('error', e));
  s.write = (buf) => { if (!s.closed) port.write(buf); };
  s.close = () => { if (port.isOpen) port.close(() => {}); s._closed(); };
  return s;
}

// ---- Bluetooth LE ------------------------------------------------------------------

let noble = null;                      // loaded on first use (asks for Bluetooth permission)
function loadNoble() {
  if (!noble) noble = require('@stoprocent/noble');
  return noble;
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Scan for the companion's service; null if Bluetooth is off or nothing is in range.
async function openBluetooth(address, log, { adapter = loadNoble(), platform = process.platform } = {}) {
  const n = adapter;
  const started = performance.now();
  const timings = [];
  const measure = async (label, run) => {
    const start = performance.now();
    try { return await run(); }
    finally { timings.push(`${label} ${Math.round(performance.now() - start)} ms`); }
  };
  try {
    await n.waitForPoweredOnAsync(3000);
  } catch {
    return { error: `Bluetooth ${n.state || 'unavailable'}` };
  }
  const windows = platform === 'win32';
  const found = await new Promise((resolve) => {
    let settled = false;
    const done = (p) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      n.removeListener('discover', onFind);
      n.stopScanningAsync().catch(() => {});
      resolve(p);
    };
    const onFind = (p) => {
      if (address && ![p.id, p.address].some((a) => String(a).toLowerCase() === address.toLowerCase())) return;
      const adv = p.advertisement;
      if (windows && adv?.localName === 'AI Companion Pair') return;
      // Windows can expose the scan response without its service UUID. The
      // name identifies a candidate, but GATT discovery and the AIC1 read verify it.
      if (!windows || adv?.serviceUuids?.includes(BLE_SERVICE) || adv?.localName === 'AI Companion') done(p);
    };
    const t = setTimeout(() => done(null), BLE_SCAN_MS);
    n.on('discover', onFind);
    n.startScanningAsync(windows ? [] : [BLE_SERVICE], windows).catch(() => done(null));
  });
  if (!found) return null;
  timings.push(`scan ${Math.round(performance.now() - started)} ms`);
  const label = `BLE:${found.address && found.address !== 'unknown' ? found.address : found.id}`;
  log(`found the companion over Bluetooth (${label}), connecting`);
  try {
    await measure('link', () => withTimeout(found.connectAsync(), windows ? BLE_WINDOWS_LINK_MS : BLE_PAIRING_MS, 'Bluetooth connect'));
    const services = await measure('services',
      () => withTimeout(found.discoverServicesAsync([BLE_SERVICE]), 15000, 'GATT services'));
    const service = services.find((s) => s.uuid === BLE_SERVICE);
    if (!service) throw new Error('companion Bluetooth service missing');
    const characteristics = await measure('characteristics', () => withTimeout(
      service.discoverCharacteristicsAsync([BLE_RX, BLE_TX, BLE_OTA]), 15000, 'GATT characteristics'));
    const rx = characteristics.find((c) => c.uuid === BLE_RX);
    const tx = characteristics.find((c) => c.uuid === BLE_TX);
    if (!rx || !tx) throw new Error('companion service incomplete');
    // The secured read works with an existing bond. macOS also uses it to
    // trigger pairing. Windows needs an explicit fallback for a security error.
    const readIdentity = () => measure('identity', () => withTimeout(
      rx.readAsync(), windows ? BLE_WINDOWS_LINK_MS : BLE_PAIRING_MS, 'Bluetooth identity'));
    const hello = await readIdentity().catch(async (error) => {
      if (!windows || !/access denied|protocol error/i.test(error.message)) throw error;
      await measure('pairing', () => withTimeout(found.pairAsync(), BLE_PAIRING_MS, 'Windows Bluetooth pairing'));
      return readIdentity();
    });
    if (hello.toString('latin1') !== 'AIC1') throw new Error('unexpected companion Bluetooth protocol');
    const s = new Stream(label);
    await measure('notifications', () => withTimeout(tx.subscribeAsync(), 15000, 'Bluetooth notifications'));
    const onData = (d) => s.emit('data', d);
    const onDisconnect = () => s._closed();
    tx.on('data', onData);
    found.once('disconnect', onDisconnect);
    s.once('close', () => {
      tx.removeListener('data', onData);
      found.removeListener('disconnect', onDisconnect);
    });
    // Writes in order, in 20-byte pieces with response.
    let chain = Promise.resolve();
    s.write = (buf) => {
      chain = chain.then(async () => {
        for (let i = 0; i < buf.length && !s.closed; i += BLE_CHUNK) await rx.writeAsync(buf.subarray(i, i + BLE_CHUNK), false);
      }).catch((e) => { s.emit('error', e); s.close(); });
    };
    s.close = () => { found.disconnectAsync().catch(() => {}); s._closed(); };
    // Firmware update data (only firmware with OTA has this characteristic):
    // [u32 LE offset][bytes], write without response, as large as the MTU allows.
    const ota = characteristics.find((c) => c.uuid === BLE_OTA);
    if (ota) {
      s.otaChunk = Math.max(16, Math.min(508, (found.mtu || 23) - 3 - 4));
      s.writeOta = async (offset, bytes) => {
        const head = Buffer.alloc(4);
        head.writeUInt32LE(offset);
        await ota.writeAsync(Buffer.concat([head, bytes]), true);
      };
    }
    return s;
  } catch (e) {
    await withTimeout(found.disconnectAsync(), 1000, 'Bluetooth disconnect').catch(() => {});
    throw e;
  } finally {
    log(`Bluetooth timings: ${timings.join(', ')}`);
  }
}

// Release the Bluetooth stack (native threads would keep the process alive on quit).
function shutdownBluetooth() {
  if (!noble) return;
  try { noble.stopScanningAsync().catch(() => {}); noble.stop(); } catch { /* already stopped */ }
  noble = null;
}

module.exports = { findSerial, openSerial, openBluetooth, shutdownBluetooth };
