// The states of the approved pictures, for comparing the real screen with them. No sound:
// a stand-in reports where the transport would be. Only main.jsx uses this.
import { W } from '../shell/words.js';
import { addNotes, newProject, starterKeys, withTrack } from './project.js';

const still = (state) => ({
  latency: 48,
  apply() {},
  press: () => 0,
  release: () => 0,
  transport() {},
  sample() {},
  subscribe(fn) {
    fn({ type: 'state', counting: 0, ...state });
    return () => {};
  },
});

// Handlers the app's route would give, so the header is drawn as the picture draws it.
const noop = () => {};
const host = {
  saved: true,
  onRecordPlace: noop,
  onMix: noop,
  onPlayMode: noop,
  onArrange: noop,
  onLibrary: noop,
  onSettings: noop,
  onProject: noop,
  onMore: noop,
  onAddTrack: noop,
};

export async function pictureProps(name) {
  const project = { ...newProject({ name: 'Night Ferry' }), click: true };
  const base = { host, initial: { project, undo: true, redo: true, noMidi: false } };
  const playing = (beat) => still({ playing: true, beat });
  if (name === 'make_pads') return { ...base, sound: playing(1.5) };
  if (name === 'make_how-hard')
    return { ...base, sound: playing(1.5), initial: { ...base.initial, ui: { hard: true } } };
  if (name === 'make_empty') {
    const empty = withTrack(project, 'beat', (t) => ({
      variations: t.variations.map((v) => ({
        ...v,
        cells: v.cells.map((row) => row.map(() => null)),
      })),
    }));
    return { ...base, sound: playing(1.5), initial: { ...base.initial, project: empty } };
  }
  if (name === 'make_notes' || name === 'make_no-midi') {
    const notes = starterKeys(9, 1);
    const clean = withTrack(project, 'keys', () => ({ notes: [] }));
    const drawn = addNotes(clean, 'keys', notes);
    const chosen = drawn.tracks[2].notes.findIndex((n) => n.beat === 12 && n.note === 57);
    return {
      ...base,
      sound: playing(6),
      initial: {
        ...base.initial,
        project: drawn,
        track: 'keys',
        note: chosen,
        noMidi: name === 'make_no-midi',
      },
    };
  }
  if (name === 'make_chop') {
    // A generated stand-in for the picture's vocal: 16 bursts across bars 1 to 13.
    const rate = 8000;
    const length = Math.round((13 * 240 * rate) / 92);
    const data = new Float32Array(length);
    let seed = 7;
    for (let i = 0; i < length; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed >>> 9) / 4194304 - 1;
      data[i] = noise * (0.25 + 0.75 * Math.abs(Math.sin(i / 1300)));
    }
    const from = Math.round(length * 0.08);
    const to = Math.round(length * 0.92);
    const moved = [0, 5, 11, 18, 24, 31, 36, 43, 50, 55, 62, 68, 74, 81, 87, 93].map((percent) =>
      Math.round(from + ((to - from) * percent) / 100)
    );
    return {
      ...base,
      sound: still({ playing: false, beat: 0 }),
      initial: {
        ...base.initial,
        page: 'chop',
        sample: { name: 'Lead vocal', rate, channels: [data] },
        chop: { range: [from, to], moved, chosen: 2 },
        heard: 2,
      },
    };
  }
  if (name === 'menu_key' || name === 'menu_count-in') return { ...base, sound: playing(1.5) };
  throw new Error(`${W.fileFailed} ${name}`);
}
