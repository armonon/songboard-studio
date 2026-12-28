// A take made each way the Record screen can make one, placed as the screen places it
// (record/takes.js cutPasses), must be heard on the beat it was sung on.
import { describe, expect, it } from 'vitest';
import { addTake, cutPasses, newTrack } from '../record/takes.js';
import { resample, songSources } from './songSources.js';

const RATE = 48000;
const BPM = 93;
const BAR = 240 / BPM; // seconds

/**
 * A recording that opened when bar `from` began, of a click sung on the third beat of that
 * bar (and of each time round `loop`), arriving `late` seconds after the beat.
 */
function recording({ rate, late, from = 2, loop = null }) {
  const seconds = loop ? 2 * (loop[1] - loop[0]) * BAR + late : 2 * BAR;
  const data = new Float32Array(Math.round(seconds * rate));
  const rounds = loop ? 2 : 1;
  for (let round = 0; round < rounds; round += 1) {
    const at = (loop ? round * (loop[1] - loop[0]) * BAR : 0) + BAR / 2 + late;
    data.fill(0.5 + 0.2 * round, Math.round(at * rate), Math.round(at * rate) + 20);
  }
  return { data, rate, from, loop };
}

/** As RecordScreen's `place` does it, then as Mix reads it. */
function heard({ data, rate, from, loop }, shift) {
  const passes = cutPasses({
    audio: 'a',
    from,
    seconds: data.length / rate - shift,
    barSeconds: BAR,
    shift,
    loop,
    peaks: [],
  });
  const track = passes.reduce(addTake, newTrack('voice-1', 'voice', 'Voice'));
  const out = songSources(
    {},
    { beat: false, tracks: [track] },
    new Map([['a', resample(data, rate, RATE)]]),
    {
      bpm: BPM,
      rate: RATE,
    }
  )['voice-1'].l;
  const at = out.findIndex((v) => Math.abs(v) > 0.25);
  return { at, value: out[at + 8] };
}

const onTheBeat = (from) => Math.round((from - 1 + 0.5) * BAR * RATE);

// `shift` is what each recorder has the screen store (RecordScreen: meta.shift).
const WAYS = {
  // record/recorder.js: the timing check's figure, or nothing where it has not been run.
  'the browser recorder, not checked': { rate: 48000, late: 0, shift: 0 },
  'the browser recorder, checked at 30 ms': { rate: 48000, late: 0.03, shift: 0.03 },
  'the browser recorder at 44.1 kHz': { rate: 44100, late: 0.03, shift: 0.03 },
  // record/engineRig.js shiftSeconds(): the engine's own delay, or the measured frames.
  'the engine recorder, not checked': { rate: 48000, late: 112 / 48000, shift: 112 / 48000 },
  'the engine recorder, checked to the sample': {
    rate: 48000,
    late: 4214 / 48000,
    shift: 4214 / 48000,
  },
};

describe('a recorded take in the song', () => {
  for (const [name, way] of Object.entries(WAYS)) {
    it(`is on its beat: ${name}`, () => {
      const { at } = heard(recording(way), way.shift);
      expect(Math.abs(at - onTheBeat(2))).toBeLessThanOrEqual(2);
    });

    it(`plays the last time round a loop on its beat: ${name}`, () => {
      const loop = [3, 5];
      const made = recording({ ...way, from: 3, loop });
      const { at, value } = heard(made, way.shift);
      expect(Math.abs(at - onTheBeat(3))).toBeLessThanOrEqual(2);
      expect(value).toBeCloseTo(0.7, 1); // the second time round, the take the screen picks
    });
  }
});
