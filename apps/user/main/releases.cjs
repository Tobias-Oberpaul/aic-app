'use strict';

const { createHash } = require('node:crypto');
const { checkImage } = require('./firmware-update.cjs');

const REPO = 'https://github.com/Tobias-Oberpaul/aic';
const FEED = `${REPO}/releases/latest/download/updates.json`;
const APP_COMPARISONS = 'https://api.github.com/repos/Tobias-Oberpaul/aic-app/compare/';
const REVISION = /^[a-f0-9]{40}$/;
const BOARD = 'Waveshare ESP32-S3-Touch-AMOLED-2.16';
const FIRMWARE_ASSET = 'AI-Companion-Firmware-2.16.bin';
const MAX_IMAGE = 3 * 1024 * 1024;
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
  const fw = payload.firmware;
  if (fw?.board !== BOARD || !Number.isInteger(fw.size) || fw.size < 64 * 1024 || fw.size > MAX_IMAGE ||
      typeof fw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fw.sha256)) {
    throw new Error('Invalid firmware release assets');
  }
  return { version: payload.version, firmware: { board: fw.board, size: fw.size, sha256: fw.sha256 } };
}

function firmwareUpdate(feed, health) {
  if (!feed || !health?.connected || health.ota !== true || feed.firmware.board !== health.board ||
      !isNewer(feed.version, health.fw)) return null;
  return { ...feed.firmware, version: feed.version };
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

async function checkAppRevision(revision, fetcher = fetch) {
  if (typeof revision !== 'string' || !REVISION.test(revision)) return 'unknown';
  const response = await fetcher(`${APP_COMPARISONS}${revision}...main?per_page=1&page=2`, {
    cache: 'no-store', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return 'unknown';
  const comparison = JSON.parse(await readBounded(response, 256 * 1024));
  switch (comparison.status) {
    case 'ahead': return 'available';
    case 'identical': return 'current';
    case 'behind':
    case 'diverged': return 'custom';
    default: throw new Error('Invalid app revision comparison');
  }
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

module.exports = { BOARD, parseFeed, firmwareUpdate, fetchFeed, checkAppRevision, downloadFirmware };
