import { W, fill } from '../mock/words.js';

export const minus = (text) => String(text).replace('-', '−');
export const oneDecimal = (value) => minus((Math.round(value * 10) / 10 || 0).toFixed(1));
export const dbText = (value) => fill(W.levelDb, oneDecimal(value));
export const panText = (pan) =>
  pan === 0 ? W.centre : fill(pan < 0 ? W.leftN : W.rightN, Math.abs(pan));

/** The sound's sample rate. */
export const RATE = 48000;

export function barPosition(frame, sampleRate, tempo) {
  const beats = Math.floor((frame * tempo) / (60 * sampleRate));
  return `${Math.floor(beats / 4) + 1}.${(beats % 4) + 1}`;
}
