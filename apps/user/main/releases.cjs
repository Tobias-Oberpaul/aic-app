'use strict';

const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { checkImage } = require('./firmware-update.cjs');

const REPO = 'https://github.com/Tobias-Oberpaul/aic-website';
const FEED = `${REPO}/releases/latest/download/updates.json`;
const BOARD = 'Waveshare ESP32-S3-Touch-AMOLED-2.16';
const APP_ASSETS = {
  'win32-x64': 'AI-Companion-Portable.exe',
  'darwin-arm64': 'AI-Companion-mac-arm64.dmg',
  'darwin-x64': 'AI-Companion-mac-x64.dmg',
};
const FIRMWARE_ASSET = 'AI-Companion-Firmware-2.16.bin';
const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_APP_SIZE = 512 * 1024 * 1024;
const VERSION = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;

function isNewer(released, installed) {
  if (!VERSION.test(released) || !VERSION.test(installed)) return false;
  const left = released.split('.').map(Number);
  const right = installed.split('.').map(Number);
  const firstDifference = left.findIndex((value, i) => value !== right[i]);
  return firstDifference >= 0 && left[firstDifference] > right[firstDifference];
}

function assetUrl(version, name) {
  return `${REPO}/releases/download/v${version}/${name}`;
}

function parseFeed(payload) {
  if (payload?.schema !== 1 || typeof payload.version !== 'string' || !VERSION.test(payload.version)) {
    throw new Error('Invalid release manifest');
  }
  if (!Array.isArray(payload.app)) throw new Error('Invalid desktop release assets');
  const app = Object.keys(APP_ASSETS).filter((key) => payload.app.includes(key));
  const fw = payload.firmware;
  if (app.length !== payload.app.length ||
      fw?.board !== BOARD || !Number.isInteger(fw.size) || fw.size < 64 * 1024 || fw.size > MAX_IMAGE ||
      typeof fw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fw.sha256)) {
    throw new Error('Invalid release assets');
  }
  const windows = payload.windows;
  if (windows !== undefined && (!app.includes('win32-x64') || !Number.isInteger(windows?.size) ||
      windows.size < 1024 * 1024 || windows.size > MAX_APP_SIZE ||
      typeof windows.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(windows.sha256))) {
    throw new Error('Invalid Windows update metadata');
  }
  return { version: payload.version, app, windows: windows && { size: windows.size, sha256: windows.sha256 },
    firmware: { board: fw.board, size: fw.size, sha256: fw.sha256 } };
}

function appUpdate(feed, installed, platform, arch) {
  const key = `${platform}-${arch}`;
  if (!feed?.app.includes(key) || !isNewer(feed.version, installed)) return null;
  return { version: feed.version, url: assetUrl(feed.version, APP_ASSETS[key]),
    ...(key === 'win32-x64' ? feed.windows : null) };
}

function firmwareUpdate(feed, health) {
  if (!feed || !health?.connected || health.ota !== true || feed.firmware.board !== health.board ||
      !isNewer(feed.version, health.fw)) return null;
  return { ...feed.firmware, version: feed.version };
}

function testFirmwareUpdate(version, health) {
  if (!version || !health?.connected || health.board !== BOARD || (health.proto ?? 0) < 2) return null;
  // This known development baseline already implements OTA but predates the pong capability flag.
  const legacyOta = /^bb14830(?:-dirty)?$/.test(health.fw);
  return legacyOta || (health.ota === true && isNewer(version, health.fw)) ? { version, source: 'bundled' } : null;
}

async function readBounded(response, limit) {
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > limit) throw new Error('Download exceeds declared size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function fetchFeed(fetcher = fetch) {
  const response = await fetcher(FEED, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  return parseFeed(JSON.parse(await readBounded(response, 16 * 1024)));
}

function imageVersion(image) {
  const bad = checkImage(image);
  if (bad) throw new Error(bad);
  const stringAt = (offset) => image.subarray(offset, offset + 32).toString('ascii').split('\0')[0];
  // ESP image header (24 bytes), first segment header (8), app descriptor.
  if (image.readUInt16LE(12) !== 9 || image.readUInt32LE(32) !== 0xabcd5432 || stringAt(80) !== 'ai_companion') {
    throw new Error('Not an AI Companion image for ESP32-S3');
  }
  return stringAt(48);
}

async function downloadFirmware(offer, fetcher = fetch) {
  const response = await fetcher(assetUrl(offer.version, FIRMWARE_ASSET), { signal: AbortSignal.timeout(45_000) });
  const image = await readBounded(response, offer.size);
  if (image.length !== offer.size || createHash('sha256').update(image).digest('hex') !== offer.sha256 ||
      imageVersion(image) !== offer.version) {
    throw new Error('Firmware does not match the published release');
  }
  return image;
}

async function downloadWindows(offer, destination, fetcher = fetch) {
  const response = await fetcher(assetUrl(offer.version, APP_ASSETS['win32-x64']), {
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`);
  const digest = createHash('sha256');
  let length = 0;
  const check = new Transform({
    transform(chunk, _encoding, done) {
      length += chunk.length;
      if (length > offer.size) return done(new Error('Download exceeds declared size'));
      digest.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(response.body, check, createWriteStream(destination, { flags: 'wx' }));
  if (length !== offer.size || digest.digest('hex') !== offer.sha256) {
    throw new Error('Windows executable does not match the published release');
  }
}

module.exports = {
  APP_ASSETS, BOARD, FIRMWARE_ASSET, VERSION, parseFeed, appUpdate, firmwareUpdate,
  fetchFeed, downloadFirmware, downloadWindows, imageVersion, testFirmwareUpdate,
};
