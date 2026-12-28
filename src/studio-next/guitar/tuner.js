// The guitar tuner: which string, how far off, and which of the three sentences to show.
// The ear is the Record screen's (../record/pitch.js); this adds tunings, the verdict and a
// little steadiness, and changes nothing there.
import { cents, detectPitch } from '../record/pitch.js';

/** Strings from the lowest (highest string number) to the highest, as on the card. */
const strings = (names, hz) =>
  names.map((name, i) => ({ name, string: names.length - i, hz: hz[i] }));

export const TUNINGS = {
  standard: {
    word: 'tuningStandard',
    name: 'Standard',
    strings: strings(['E', 'A', 'D', 'G', 'B', 'E'], [82.41, 110, 146.83, 196, 246.94, 329.63]),
  },
  dropD: {
    word: 'tuningDropD',
    name: 'Drop D',
    strings: strings(['D', 'A', 'D', 'G', 'B', 'E'], [73.42, 110, 146.83, 196, 246.94, 329.63]),
  },
  halfDown: {
    word: 'tuningHalfDown',
    name: 'Half step down',
    strings: strings(
      ['E♭', 'A♭', 'D♭', 'G♭', 'B♭', 'E♭'],
      [77.78, 103.83, 138.59, 185, 233.08, 311.13]
    ),
  },
  bass: {
    word: 'tuningBass',
    name: 'Bass',
    strings: strings(['E', 'A', 'D', 'G'], [41.2, 55, 73.42, 98]),
  },
};

/** The ear hears 60 to 500 Hz. A string below that cannot be tuned until its range is wider. */
export const HEARD_FROM = 60;
export const canHear = (string) => string.hz >= HEARD_FROM;

/** Closer than this many cents is "In tune." */
export const IN_TUNE = 5;

/**
 * What to show for a pitch in Hz. `string` is an index into the tuning's strings when one was
 * chosen by hand, else the nearest string is taken. `words` is the key of the sentence.
 */
export function readTuner(hz, tuning = 'standard', string = null) {
  const list = TUNINGS[tuning]?.strings;
  if (!list) throw new Error(`There is no tuning called ${tuning}.`);
  if (!(hz > 0)) return null;
  const index =
    string != null
      ? string
      : list.reduce(
          (best, s, i) =>
            Math.abs(cents(hz, s.hz)) < Math.abs(cents(hz, list[best].hz)) ? i : best,
          0
        );
  const target = list[index];
  const off = cents(hz, target.hz);
  const state = Math.abs(off) <= IN_TUNE ? 'good' : off < 0 ? 'low' : 'high';
  return {
    index,
    string: target.string,
    name: target.name,
    target: target.hz,
    hz,
    cents: off,
    state,
    words: { good: 'tunerGood', low: 'tunerLow', high: 'tunerHigh' }[state],
  };
}

/**
 * A tuner that holds steady: the middle of the last three pitches it heard, and nothing after
 * `quiet` stretches in a row without a clear note.
 */
export function createTuner({ tuning = 'standard', quiet = 4 } = {}) {
  let recent = [];
  let silent = 0;
  let chosen = tuning;
  return {
    setTuning(next) {
      if (!TUNINGS[next]) throw new Error(`There is no tuning called ${next}.`);
      chosen = next;
      recent = [];
    },
    /** `samples`: a short stretch of the dry input (2048 or more at 48 kHz). */
    hear(samples, sampleRate, string = null) {
      return this.pitch(detectPitch(samples, sampleRate), string);
    },
    /** The same from a pitch already found (the recorder's `sample()` gives one). */
    pitch(hz, string = null) {
      if (hz > 0) {
        silent = 0;
        recent = [...recent, hz].slice(-3);
      } else if (++silent >= quiet) recent = [];
      if (!recent.length) return null;
      const sorted = [...recent].sort((a, b) => a - b);
      return readTuner(sorted[Math.floor(sorted.length / 2)], chosen, string);
    },
  };
}
