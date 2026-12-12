'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { decodeImaLine, encodeIma } = require('./adpcm.cjs');

test('IMA ADPCM lines decode back to speech-like audio', () => {
  const samples = Array.from({ length: 1024 }, (_, i) =>
    Math.round(6000 * Math.sin(i * 0.07) + 2500 * Math.sin(i * 0.31)));
  const state = { predictor: 0, index: 0 };
  // Two lines, each starting from the encoder state the previous one ended in.
  const pcm = Buffer.concat([encodeIma(samples.slice(0, 512), state), encodeIma(samples.slice(512), state)]
    .map(decodeImaLine));
  assert.equal(pcm.length, 2048);
  let error = 0, power = 0;
  for (let i = 0; i < samples.length; i++) {
    error += (pcm.readInt16LE(i * 2) - samples[i]) ** 2;
    power += samples[i] ** 2;
  }
  assert.ok(10 * Math.log10(power / error) > 15, 'signal-to-noise above 15 dB');
});

test('malformed lines are rejected', () => {
  assert.equal(decodeImaLine('***'), null);
  assert.equal(decodeImaLine(Buffer.from([0, 0, 99, 1]).toString('base64')), null);   // step index > 88
  assert.equal(decodeImaLine(Buffer.from([0, 0, 0]).toString('base64')), null);       // no samples
});
