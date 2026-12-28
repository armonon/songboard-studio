import { describe, expect, it } from 'vitest';
import { fromWav, quantise } from './encode.js';
import * as lame from './vendor/lamejs/lamejs.js';
import { md5 } from './md5.js';
import { crc16, DECODER_DELAY, ENCODER_DELAY } from './mp3.js';
import { writeWav } from './wav.js';

const RATE = 48000;
const tone = (frames, level = 0.5) =>
  Float32Array.from({ length: frames }, (_, i) => level * Math.sin((2 * Math.PI * 440 * i) / RATE));
const wav = (frames) =>
  writeWav({ l: tone(frames), r: tone(frames, 0.25) }, RATE, { bits: 32, title: 'Ω', artist: 'A' });
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const word = (bytes) => new TextDecoder('latin1').decode(bytes);

describe('md5', () => {
  it('matches the published digests', () => {
    const of = (text) => hex(md5(new TextEncoder().encode(text)));
    expect(of('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(of('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
  });
});

describe('quantise', () => {
  it('leaves exact steps alone and clips at full scale', () => {
    const x = Float32Array.of(0, 0.5, -1, 1, 2);
    expect([...quantise(x, 16)]).toEqual([0, 16384, -32768, 32767, 32767]);
  });
});

describe('FLAC', () => {
  it('states the rate, size, length and the check sum of the samples', () => {
    const frames = 5000;
    const flac = fromWav(wav(frames), 'flac', { bits: 16 });
    expect(word(flac.subarray(0, 4))).toBe('fLaC');
    const info = flac.subarray(8, 42);
    const packed = BigInt(`0x${hex(info.subarray(10, 18))}`);
    expect(Number(packed >> 44n)).toBe(RATE);
    expect(Number((packed >> 36n) & 31n)).toBe(15); // bits - 1
    expect(Number(packed & 0xfffffffffn)).toBe(frames);
    const left = quantise(tone(frames), 16, { seed: 1 });
    const right = quantise(tone(frames, 0.25), 16, { seed: 2 });
    const raw = new Int16Array(frames * 2);
    for (let i = 0; i < frames; i += 1) raw.set([left[i], right[i]], 2 * i);
    expect(hex(info.subarray(18))).toBe(hex(md5(new Uint8Array(raw.buffer))));
    expect(flac.length).toBeLessThan(frames * 4);
  });
});

describe('MP3', () => {
  it('says how many samples a player should drop at each end', () => {
    const frames = 30000;
    const mp3 = fromWav(wav(frames), 'mp3', { kbps: 320, lame });
    expect(word(mp3.subarray(0, 3))).toBe('ID3');
    const at = word(mp3.subarray(0, 600)).indexOf('Info');
    const start = at - 36;
    const view = new DataView(mp3.buffer, start);
    const tag = 36 + 120;
    expect(word(mp3.subarray(start + tag, start + tag + 4))).toBe('LAME');
    const bytes = mp3.subarray(start + tag + 21, start + tag + 24);
    const delay = (bytes[0] << 4) | (bytes[1] >> 4);
    const padding = ((bytes[1] & 15) << 8) | bytes[2];
    const audioFrames = view.getUint32(36 + 8);
    expect(delay).toBe(ENCODER_DELAY);
    expect(padding).toBeGreaterThanOrEqual(DECODER_DELAY);
    expect(audioFrames * 1152 - delay - padding).toBe(frames);
    expect(view.getUint16(tag + 34)).toBe(crc16(mp3.subarray(start, start + tag + 34)));
    expect(start + view.getUint32(36 + 12)).toBe(mp3.length);
  });
});
