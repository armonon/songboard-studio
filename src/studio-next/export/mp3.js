// MP3 around the vendored LAME port (vendor/lamejs, LGPL-3.0, unmodified): the names as an ID3
// tag, then the "Info" frame that tells a player how many samples to drop at each end, then the
// audio. The library writes neither, so both are written here.

/** Samples LAME puts in front of the sound. A decoder adds 529 of its own. */
export const ENCODER_DELAY = 576;
export const DECODER_DELAY = 529;
const FRAME = 1152; // samples in one MPEG-1 layer III frame
const VERSION = 'LAME3.98r'; // the LAME the library was ported from
const text = new TextEncoder();

const join = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** CRC-16 as LAME's tag uses it (polynomial 0x8005, bits reversed, from zero). */
export function crc16(bytes, from = 0) {
  let crc = from;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

/** ID3v2.3 with the title and artist, in UTF-16 so any name survives. */
function id3({ title, artist }) {
  const frames = [
    ['TIT2', title],
    ['TPE1', artist],
  ]
    .filter(([, value]) => value)
    .map(([id, value]) => {
      const body = new Uint8Array(3 + value.length * 2);
      body.set([1, 0xff, 0xfe]);
      for (let i = 0; i < value.length; i += 1) {
        body[3 + i * 2] = value.charCodeAt(i) & 255;
        body[4 + i * 2] = value.charCodeAt(i) >> 8;
      }
      const head = new Uint8Array(10);
      head.set(text.encode(id));
      new DataView(head.buffer).setUint32(4, body.length);
      return join([head, body]);
    });
  if (!frames.length) return new Uint8Array(0);
  const all = join(frames);
  const size = all.length;
  const head = Uint8Array.of(0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0);
  for (let i = 0; i < 4; i += 1) head[9 - i] = (size >> (7 * i)) & 127;
  return join([head, all]);
}

/** A silent frame holding LAME's "Info" tag (constant bit rate). */
function infoFrame(audio, { rate, kbps, padding }) {
  const size = Math.floor((144000 * kbps) / rate);
  const frame = new Uint8Array(size);
  frame.set(audio.subarray(0, 4)); // the same header as the audio's
  frame[2] &= ~0x02; // without the padding byte
  const view = new DataView(frame.buffer);
  const at = 36; // 4 bytes of header and 32 of side information (MPEG-1, two channels)
  const frames = countFrames(audio);
  const bytes = size + audio.length;
  frame.set(text.encode('Info'), at);
  view.setUint32(at + 4, 0x0f); // frames, bytes, seek table, quality
  view.setUint32(at + 8, frames);
  view.setUint32(at + 12, bytes);
  for (let i = 0; i < 100; i += 1) frame[at + 16 + i] = Math.floor((i * 256) / 100);
  view.setUint32(at + 116, 0);
  const lame = at + 120;
  frame.set(text.encode(VERSION), lame);
  frame[lame + 9] = 0x01; // tag revision 0, constant bit rate
  frame[lame + 20] = Math.min(255, kbps);
  frame[lame + 21] = ENCODER_DELAY >> 4;
  frame[lame + 22] = ((ENCODER_DELAY & 15) << 4) | (padding >> 8);
  frame[lame + 23] = padding & 255;
  view.setUint32(lame + 28, bytes);
  view.setUint16(lame + 32, crc16(audio));
  view.setUint16(lame + 34, crc16(frame.subarray(0, lame + 34)));
  return frame;
}

/** How many MPEG frames are in a constant bit rate stream. */
function countFrames(audio) {
  const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const RATES = [44100, 48000, 32000];
  let count = 0;
  for (let at = 0; at + 4 <= audio.length; count += 1) {
    if (audio[at] !== 0xff || (audio[at + 1] & 0xe0) !== 0xe0) throw new Error('Broken MP3 frame.');
    const size = Math.floor((144000 * KBPS[audio[at + 2] >> 4]) / RATES[(audio[at + 2] >> 2) & 3]);
    at += size + ((audio[at + 2] >> 1) & 1);
  }
  return count;
}

/**
 * `channels`: [left, right] as 16-bit whole numbers; `Encoder` is the library's Mp3Encoder.
 * `rate` 44100 or 48000. Returns { bytes, delay, padding }: a player that reads the tag drops
 * delay + 529 samples at the start and padding − 529 at the end, and has the song to the sample.
 */
export function encodeMp3(Encoder, [left, right], rate, { kbps = 320, title, artist } = {}) {
  const encoder = new Encoder(2, rate, kbps);
  const parts = [];
  const step = FRAME * 8;
  for (let at = 0; at < left.length; at += step) {
    parts.push(
      new Uint8Array(
        encoder.encodeBuffer(left.subarray(at, at + step), right.subarray(at, at + step))
      )
    );
  }
  parts.push(new Uint8Array(encoder.flush()));
  const audio = join(parts);
  const padding = countFrames(audio) * FRAME - ENCODER_DELAY - left.length;
  if (padding < DECODER_DELAY || padding > 4095) {
    throw new Error(`The MP3 ends ${padding} samples after the song.`);
  }
  const bytes = join([id3({ title, artist }), infoFrame(audio, { rate, kbps, padding }), audio]);
  return { bytes, delay: ENCODER_DELAY, padding };
}
