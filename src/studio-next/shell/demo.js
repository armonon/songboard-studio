// The demo song: notes for the studio's own instruments, so it is there at once with nothing
// to download. A beat, a bass line and chords over four bars in A minor.
import { BAR_STEPS, emptyCells, newProject } from '../make/project.js';

const ROOTS = [45, 41, 48, 43]; // A, F, C, G: one bar each
const CHORDS = [
  [57, 60, 64],
  [57, 60, 65],
  [55, 60, 64],
  [55, 59, 62],
];

function beat(track) {
  const variation = track.variations[0];
  const cells = emptyCells();
  const hit = (pad, step, v) => (cells[pad][step] = { v });
  for (let bar = 0; bar < variation.bars; bar += 1) {
    const at = bar * BAR_STEPS;
    for (const step of [0, 7, 10]) hit(0, at + step, 0.9);
    for (const step of [4, 12]) hit(1, at + step, 0.8);
    for (let step = 0; step < BAR_STEPS; step += 2) hit(2, at + step, step % 4 ? 0.4 : 0.6);
  }
  return { ...track, variations: [{ ...variation, cells }, ...track.variations.slice(1)] };
}

const notes = (track) => ({
  ...track,
  bars: 4,
  notes:
    track.id === 'bass'
      ? ROOTS.flatMap((root, bar) =>
          [0, 1.5, 2.5].map((beatAt) => ({
            id: `demo-bass-${bar}-${beatAt}`,
            note: root,
            beat: bar * 4 + beatAt,
            length: beatAt ? 0.75 : 1.25,
            velocity: 0.8,
          }))
        )
      : CHORDS.flatMap((chord, bar) =>
          chord.map((note) => ({
            id: `demo-keys-${bar}-${note}`,
            note,
            beat: bar * 4,
            length: 3.5,
            velocity: 0.55,
          }))
        ),
});

/** `doc`: a new document; returns it with the demo in it. */
export function demoDocument(doc) {
  const tracks = newProject().tracks.map((track) =>
    track.kind === 'beat' ? (track.id === 'beat' ? beat(track) : track) : notes(track)
  );
  return {
    ...doc,
    tempoMap: [{ beat: 0, bpm: 92 }],
    key: { tonic: 9, mode: 'minor' },
    make: { ...doc.make, tracks },
  };
}
