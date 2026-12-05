'use strict';

const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MODEL_FILE = 'ggml-large-v3.bin';
const MODEL_BYTES = 3_095_033_483;
const MODEL_SHA256 = '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2';
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/362722b/${MODEL_FILE}`;

async function downloadModel(target, { signal, progress }) {
  const partial = `${target}.part`;
  const hash = createHash('sha256');
  let bytes = 0;
  let percent = 0;
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    const response = await fetch(MODEL_URL, { signal });
    if (!response.ok || !response.body) throw new Error(`Model download returned HTTP ${response.status}`);
    const verify = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > MODEL_BYTES) return done(new Error('Whisper model exceeds the expected size'));
        hash.update(chunk);
        const next = Math.min(99, Math.floor(100 * bytes / MODEL_BYTES));
        if (next !== percent) {
          percent = next;
          progress(percent);
        }
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(partial), { signal });
    if (bytes !== MODEL_BYTES || hash.digest('hex') !== MODEL_SHA256) {
      throw new Error('Whisper model failed size or SHA-256 verification');
    }
    signal.throwIfAborted();
    await fs.rename(partial, target);
  } finally {
    await fs.rm(partial, { force: true });
  }
}

module.exports = { MODEL_FILE, MODEL_BYTES, downloadModel };
