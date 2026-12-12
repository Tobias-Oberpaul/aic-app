'use strict';
// IMA ADPCM voice audio from the Companion (firmware agent_link.c). Each line is
// [int16 LE predictor][uint8 step index][4-bit codes, low nibble first] and decodes
// on its own. The bridge asks for it with "codec":"ima" in the accept reply,
// because 16 kHz PCM over Bluetooth needs more than the link carries.
const STEP = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73,
  80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494,
  544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499,
  2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
  11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const MAX_LINE = 3 + 2048;   // far above the firmware's 3 + 256 bytes

// base64 -> 16-bit LE PCM Buffer, or null if malformed.
function decodeImaLine(b64) {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const raw = Buffer.from(b64, 'base64');
  if (raw.length < 4 || raw.length > MAX_LINE || raw[2] > 88) return null;
  let predictor = raw.readInt16LE(0);
  let index = raw[2];
  const out = Buffer.alloc((raw.length - 3) * 4);
  let o = 0;
  const decode = (code) => {
    const step = STEP[index];
    let delta = step >> 3;
    if (code & 4) delta += step;
    if (code & 2) delta += step >> 1;
    if (code & 1) delta += step >> 2;
    predictor = Math.max(-32768, Math.min(32767, predictor + (code & 8 ? -delta : delta)));
    index = Math.max(0, Math.min(88, index + INDEX[code]));
    out.writeInt16LE(predictor, o);
    o += 2;
  };
  for (let i = 3; i < raw.length; i++) {
    decode(raw[i] & 0x0f);
    decode(raw[i] >> 4);
  }
  return out;
}

// Reference encoder, mirrors the firmware (tests only).
function encodeIma(samples, state = { predictor: 0, index: 0 }) {
  const raw = Buffer.alloc(3 + samples.length / 2);
  raw.writeInt16LE(state.predictor, 0);
  raw[2] = state.index;
  const encode = (sample) => {
    const step = STEP[state.index];
    let diff = sample - state.predictor;
    let code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let delta = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; delta += step; }
    if (diff >= step >> 1) { code |= 2; diff -= step >> 1; delta += step >> 1; }
    if (diff >= step >> 2) { code |= 1; delta += step >> 2; }
    state.predictor = Math.max(-32768, Math.min(32767, state.predictor + (code & 8 ? -delta : delta)));
    state.index = Math.max(0, Math.min(88, state.index + INDEX[code]));
    return code;
  };
  for (let i = 0; i < samples.length; i += 2) raw[3 + i / 2] = encode(samples[i]) | (encode(samples[i + 1]) << 4);
  return raw.toString('base64');
}

module.exports = { decodeImaLine, encodeIma };
