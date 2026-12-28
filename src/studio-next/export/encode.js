// What Export wrote as WAV, again as FLAC or MP3.
import { encodeFlac } from './flac.js';
import { encodeMp3 } from './mp3.js';
import { readWav } from './wav.js';

/** Float samples as whole numbers of `bits`, with triangular noise when that loses anything. */
export function quantise(x, bits, { dither = true, seed = 1 } = {}) {
  const full = 2 ** (bits - 1);
  const out = new Int32Array(x.length);
  let state = seed >>> 0 || 1;
  const random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
  for (let i = 0; i < x.length; i += 1) {
    const v = x[i] * full;
    // Silence and samples already on a step are left alone.
    const noise = dither && !Number.isInteger(v) ? random() - random() : 0;
    out[i] = Math.max(-full, Math.min(full - 1, Math.round(v + noise)));
  }
  return out;
}

/**
 * One WAV file from writeWav, as `format` 'flac' (bits 16 or 24) or 'mp3' (kbps). `lame` is the
 * vendored library, needed for MP3 only.
 */
export function fromWav(wav, format, { bits = 24, kbps = 320, lame, gainDb = 0 } = {}) {
  const file = readWav(wav);
  const gain = 10 ** (gainDb / 20);
  const turned = (x) => (gainDb ? x.map((v) => v * gain) : x);
  const names = { title: file.tags.INAM, artist: file.tags.IART };
  // 24-bit is rounded exactly as the WAV export rounds it, so FLAC and WAV hold the same
  // samples. 16-bit gets dither.
  const whole = (depth) =>
    [file.l, file.r].map((x, side) =>
      quantise(turned(x), depth, { dither: depth < 24, seed: side + 1 })
    );
  if (format === 'flac') return encodeFlac(whole(bits), file.rate, { bits, ...names });
  const pcm = whole(16).map((x) => Int16Array.from(x));
  return encodeMp3(lame.Mp3Encoder, pcm, file.rate, { kbps, ...names }).bytes;
}
