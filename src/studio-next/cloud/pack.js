// A chunk of 32-bit float audio made smaller for the way up, to the bit. The first byte says
// how:
//   0  as it is
//   1  FLAC, 16 or 24 bit: only when every sample is exactly a value of that width
//   2  each sample's bit pattern less the one before it, the four bytes of each gathered
//      apart, then deflate: for floats that are not 24-bit values (resampled or processed)
//   3  FLAC, 16 bit, of samples as Chrome reads a 16-bit file: negatives over 32768, the
//      rest times the float nearest 1/32767 (checked on all 65,536 values, Chrome 159)
// The smallest is sent. The chunk keeps the name of its original bytes, which is checked
// after unpacking.
import { deflateSync, inflateSync } from 'fflate';
import { encodeFlac } from '../export/flac.js';
import { decodeFlacLeft } from './flacDecode.js';

const RAW = 0;
const FLAC = 1;
const FLOATS = 2;
const BROWSER16 = 3;
const FULL = 8388608;
const DOWN = Math.fround(1 / 32768);
const UP = Math.fround(1 / 32767);
const read16 = (k) => Math.fround(k * (k < 0 ? DOWN : UP));

/** The 16-bit numbers a browser read these from, or null. */
function browser16(samples) {
  const out = new Int32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    const k = Math.round(v * (v < 0 ? 32768 : 32767));
    if (!(k >= -32768 && k <= 32767) || !Object.is(read16(k), v)) return null;
    out[i] = k;
  }
  return out;
}

const tagged = (tag, payload) => {
  const out = new Uint8Array(payload.length + 1);
  out[0] = tag;
  out.set(payload, 1);
  return out;
};

/** The samples as 24-bit whole numbers, or null when any is not exactly one (-0 is not). */
function whole(samples) {
  const out = new Int32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] * FULL;
    if (!Number.isInteger(v) || v < -FULL || v >= FULL || Object.is(v, -0)) return null;
    out[i] = v;
  }
  return out;
}

function gathered(words) {
  const n = words.length;
  const out = new Uint8Array(n * 4);
  for (let i = 0, last = 0; i < n; i += 1) {
    const d = (words[i] - last) | 0;
    last = words[i];
    for (let k = 0; k < 4; k += 1) out[k * n + i] = d >>> (8 * k);
  }
  return out;
}

function spread(bytes) {
  const n = bytes.length / 4;
  const words = new Int32Array(n);
  for (let i = 0, last = 0; i < n; i += 1) {
    let d = 0;
    for (let k = 0; k < 4; k += 1) d |= bytes[k * n + i] << (8 * k);
    last = (last + d) | 0;
    words[i] = last;
  }
  return new Uint8Array(words.buffer);
}

/** `bytes`: the chunk as it is (a whole number of floats, little endian). */
export function packAudio(bytes, rate = 48000) {
  const copy = bytes.slice(); // on a four-byte boundary of its own
  const samples = new Float32Array(copy.buffer);
  let best = tagged(RAW, copy);
  const q = whole(samples);
  if (q) {
    // 16-bit material goes as 16 bit: the encoder would pay for eight empty bits.
    const short = q.every((v) => v % 256 === 0);
    const values = short ? q.map((v) => v / 256) : q;
    const flac = tagged(FLAC, encodeFlac([values, values], rate, { bits: short ? 16 : 24 }));
    if (flac.length < best.length) best = flac;
  }
  const k = browser16(samples);
  if (k) {
    const flac = tagged(BROWSER16, encodeFlac([k, k], rate, { bits: 16 }));
    if (flac.length < best.length) best = flac;
  }
  const floats = tagged(FLOATS, deflateSync(gathered(new Int32Array(copy.buffer)), { level: 6 }));
  return floats.length < best.length ? floats : best;
}

export const packPlain = (bytes) => tagged(RAW, bytes);

export function unpackAudio(stored) {
  const payload = stored.subarray(1);
  if (stored[0] === RAW) return payload.slice();
  if (stored[0] === FLOATS) return spread(inflateSync(payload));
  if (stored[0] === BROWSER16) {
    const samples = Float32Array.from(decodeFlacLeft(payload).samples, read16);
    return new Uint8Array(samples.buffer);
  }
  if (stored[0] !== FLAC) throw new Error('This was packed by a later version of the studio.');
  const flac = decodeFlacLeft(payload);
  const full = 2 ** (flac.bits - 1);
  const samples = Float32Array.from(flac.samples, (v) => v / full);
  return new Uint8Array(samples.buffer);
}
