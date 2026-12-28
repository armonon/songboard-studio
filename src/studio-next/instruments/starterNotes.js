// A bass line and chords to start from, in the project's key. Plain note lists; the synth
// spells the chords from their root (SAT_P_CHORD).
import { SCALES } from './instrumentProtocol.js';

/** The MIDI note of scale degree `degree` (0 = the key note) above `base`. */
export function degreeNote(key, scale, degree, base) {
  const { steps } = SCALES[scale] || SCALES[0];
  const octave = Math.floor(degree / steps.length);
  return base + key + 12 * octave + steps[degree - octave * steps.length];
}

// The four roots, one bar each, as degrees of a seven-note scale.
const progression = (scale) => (SCALES[scale].steps.includes(3) ? [0, 5, 2, 6] : [0, 4, 5, 3]);
// Chords are built on seven notes: the small scales borrow their major or minor.
export const chordScale = (scale) => [0, 1, 0, 3, 4, 5, 6, 7, 8, 9, 0, 1, 1][scale] ?? 0;

/** Four bars of chord roots: { note, beat, length, velocity }. */
export function starterChords(key, scale) {
  const s = chordScale(scale);
  return progression(s).map((degree, bar) => ({
    note: degreeNote(key, s, degree, 48),
    beat: bar * 4,
    length: 3.75,
    velocity: 0.6,
  }));
}

/** Four bars of bass under those chords. */
export function starterBass(key, scale) {
  const s = chordScale(scale);
  const shape = [
    { at: 0, length: 0.7, up: 0 },
    { at: 1.5, length: 0.4, up: 0 },
    { at: 2, length: 0.9, up: 0 },
    { at: 3.5, length: 0.4, up: 4 },
  ];
  return progression(s).flatMap((degree, bar) =>
    shape.map(({ at, length, up }) => ({
      note: degreeNote(key, s, degree + up, 36),
      beat: bar * 4 + at,
      length,
      velocity: at === 0 ? 0.95 : 0.75,
    }))
  );
}
