// Made-up data for the reference pictures. Nothing here is a real project.
import { W } from './words.js';

// A fixed pseudo-random stream, so every render draws the same picture.
export function seeded(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Heights (0 to 1) of the bars of a drawn waveform. `quiet` lists stretches with no sound.
export function wave(seed, count, quiet = []) {
  const next = seeded(seed);
  return Array.from({ length: count }, (_, i) => {
    const value = 0.25 + next() * 0.75;
    const at = i / count;
    return quiet.some(([from, to]) => at >= from && at < to) ? 0.04 : value;
  });
}

export const project = {
  name: 'Night Ferry',
  tempo: 92,
  key: W.aMinor,
  bars: 16,
  beatsInBar: 4,
};

// stem: the colour the track wears. A kind of track has one colour: Voice vox,
// Beat drm, Bass bas, Guitar gtr, Keys key, and music brought in oth.
export const tracks = [
  {
    id: 'vocal',
    pan: 0,
    name: 'Lead vocal',
    kind: W.voice,
    stem: 'vox',
    sound: W.cleanVocal,
    level: -6.0,
    blocks: [
      { from: 5, to: 9, seed: 11, quiet: [[0.45, 0.55]] },
      { from: 9, to: 13, seed: 12, quiet: [[0.7, 0.8]] },
    ],
    chain: [
      { name: W.cleanUp, on: true },
      { name: W.autoPitch, on: true },
      { name: W.tone, on: true },
      { name: W.squash, on: true },
      { name: W.echo, on: false },
      { name: W.reverb, on: true },
    ],
  },
  {
    id: 'guitar',
    pan: -20,
    name: 'Nylon guitar',
    kind: W.guitar,
    stem: 'gtr',
    sound: W.soundClean,
    level: -9.5,
    blocks: [{ from: 1, to: 17, seed: 21, quiet: [[0.24, 0.26]] }],
    chain: [
      { name: W.amp, on: true },
      { name: W.echo, on: false },
      { name: W.reverb, on: true },
    ],
  },
  {
    id: 'beat',
    pan: 0,
    name: 'Main beat',
    kind: W.beat,
    stem: 'drm',
    sound: W.roundKit,
    level: -4.0,
    blocks: [
      { from: 1, to: 9, seed: 31 },
      { from: 9, to: 17, seed: 32 },
    ],
    chain: [
      { name: W.squash, on: true },
      { name: W.tone, on: false },
    ],
  },
  {
    id: 'bass',
    pan: 0,
    name: 'Sub bass',
    kind: W.bassTrack,
    stem: 'bas',
    sound: W.roundBass,
    level: -7.0,
    blocks: [{ from: 5, to: 17, seed: 41, quiet: [[0.3, 0.34]] }],
    chain: [{ name: W.tone, on: true }],
  },
  {
    id: 'keys',
    pan: 25,
    name: 'Felt piano',
    kind: W.keys,
    stem: 'key',
    sound: W.softKeys,
    level: -12.0,
    blocks: [{ from: 9, to: 17, seed: 51, quiet: [[0.5, 0.56]] }],
    chain: [
      { name: W.echo, on: true },
      { name: W.reverb, on: true },
    ],
  },
];

export const stemWord = { vox: W.vocals, drm: W.drums, bas: W.bass, oth: W.other };

// Takes of bars 5 to 12, cut into parts at `edges` (bars; an edge can be moved).
// A take covers the parts from `covers[0]` to `covers[1]`: take 4 is a redo of
// one part only. `pick` is the take used for each part.
export const takes = {
  edges: [5, 7, 9, 11, 13],
  rows: [
    { n: 1, covers: [0, 3], seeds: [61, 62, 63, 64], quiet: [[[0, 0.45]], [], [], []] },
    { n: 2, covers: [0, 3], seeds: [65, 66, 67, 68], quiet: [[], [], [[0.5, 1]], [[0, 0.5]]] },
    { n: 3, covers: [0, 3], seeds: [69, 70, 71, 72], quiet: [[[0.5, 1]], [[0, 0.5]], [], []] },
    { n: 4, covers: [2, 2], seeds: [0, 0, 73, 0], quiet: [[], [], [], []] },
  ],
  pick: [3, 3, 4, 3],
  chosenPart: 2,
};
// The same part after a long session: eight takes, the four newest showing.
export const manyTakes = {
  ...takes,
  earlier: 4,
  rows: [
    { n: 5, covers: [0, 3], seeds: [81, 82, 83, 84], quiet: [[], [], [], []] },
    {
      n: 6,
      covers: [0, 3],
      seeds: [85, 86, 87, 88],
      quiet: [[], [[0, 0.3]], [], []],
      renaming: 'Best chorus',
    },
    { n: 7, covers: [2, 3], seeds: [0, 0, 89, 90], quiet: [[], [], [], []] },
    { n: 8, covers: [2, 2], seeds: [0, 0, 91, 0], quiet: [[], [], [], []] },
  ],
  pick: [6, 6, 8, 7],
};

// Sung notes in A minor for the Notes view, bars 5 to 8. row: 0 is the lowest
// row shown; a half row is a note between two notes of the key, kept as sung.
export const scaleRows = ['A3', 'B3', 'C4', 'D4', 'E4', 'F4', 'G4', 'A4'];
export const sungNotes = [
  { row: 4, from: 0.0, to: 1.5, off: -0.3 },
  { row: 4, from: 1.6, to: 2.4, off: 0 },
  { row: 5, from: 2.5, to: 3.6, off: 0.25 },
  { row: 4, from: 4.0, to: 5.0, off: 0 },
  { row: 2, from: 5.1, to: 6.4, off: -0.35, chosen: true },
  { row: 3, from: 6.5, to: 7.4, off: 0.1 },
  { row: 2, from: 8.0, to: 10.0, off: 0 },
  { row: 1, from: 10.2, to: 11.0, off: 0.3 },
  { row: 5.5, from: 11.1, to: 12.0, off: 0, kept: 'F♯4' },
  { row: 0, from: 12.2, to: 15.0, off: -0.1 },
];

// The beat: sound name, then the 16 steps of one bar (0 off, 1 soft, 2 hard).
export const kitPads = [
  W.kick,
  W.snare,
  W.hat,
  W.openHat,
  W.clap,
  W.rim,
  W.lowTom,
  W.tom,
  W.ride,
  W.crash,
  W.shaker,
  W.cowbell,
  W.conga,
  W.block,
  W.tambourine,
  W.snapPad,
];
export const padKeys = [
  'Z',
  'X',
  'C',
  'V',
  'A',
  'S',
  'D',
  'F',
  'Q',
  'W',
  'E',
  'R',
  '1',
  '2',
  '3',
  '4',
];
// Two bars. Each sound's 16 steps of bar 1 (bar 2 is a copy with one change).
const hits = {
  [W.kick]: [2, 0, 0, 0, 0, 0, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0],
  [W.snare]: [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1],
  [W.hat]: [1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0],
  [W.openHat]: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
  [W.clap]: [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0],
  [W.rim]: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
  [W.shaker]: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
  [W.conga]: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 0],
};
// The pads as they sit on the screen, top row first: pads 13 to 16, then 9 to
// 12, 5 to 8 and 1 to 4. The step grid lists the sounds in this same order.
export const padOrder = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];
export const pattern = padOrder.map((pad) => ({
  pad,
  name: kitPads[pad],
  steps: hits[kitPads[pad]] || Array(16).fill(0),
}));
// How hard each step of the chosen sound (Kick) is hit, 0 to 1.
export const kickHard = [1, 0, 0, 0, 0, 0, 0.8, 0, 0.9, 0, 0, 0, 0, 0, 0, 0];
export const NOW_STEP = 6;

// Keys notes over four bars: row in the scale (0 lowest), start and length in sixteenths.
export const rollRows = [
  'A4',
  'G4',
  'F4',
  'E4',
  'D4',
  'C4',
  'B3',
  'A3',
  'G3',
  'F3',
  'E3',
  'D3',
  'C3',
  'B2',
  'A2',
];
export const rollNotes = [
  { row: 14, at: 0, len: 8 },
  { row: 12, at: 0, len: 8 },
  { row: 10, at: 0, len: 8 },
  { row: 7, at: 8, len: 4 },
  { row: 5, at: 12, len: 4 },
  { row: 11, at: 16, len: 8 },
  { row: 9, at: 16, len: 8 },
  { row: 7, at: 16, len: 8 },
  { row: 4, at: 24, len: 3 },
  { row: 5, at: 28, len: 4 },
  { row: 13, at: 32, len: 8 },
  { row: 11, at: 32, len: 8 },
  { row: 9, at: 32, len: 8 },
  { row: 6, at: 40, len: 6 },
  { row: 10, at: 48, len: 12 },
  { row: 8, at: 48, len: 12 },
  { row: 7, at: 48, len: 12, chosen: true },
];

// stems: the colours of the project's tracks, top to bottom. date: last saved.
export const libraryProjects = [
  {
    name: 'Night Ferry',
    tempo: 92,
    key: W.aMinor,
    when: '3:12',
    date: 'Today',
    stems: ['vox', 'gtr', 'drm', 'bas', 'key'],
    chosen: true,
  },
  {
    name: 'Slow Glass',
    tempo: 120,
    key: 'C major',
    when: '2:48',
    date: '22 December',
    stems: ['vox', 'key', 'drm'],
  },
  {
    name: 'Paper Lanterns',
    tempo: 84,
    key: 'E minor',
    when: '4:05',
    date: '21 December',
    stems: ['vox', 'vox', 'gtr', 'bas'],
  },
  {
    name: 'Untitled, 21 December',
    tempo: 100,
    key: W.aMinor,
    when: '0:42',
    date: '14 December',
    stems: ['drm'],
  },
  {
    name: 'Harbour Lights (brought in)',
    tempo: 128,
    key: 'F major',
    when: '3:30',
    date: '2 December',
    stems: ['vox', 'drm', 'bas', 'oth', 'oth'],
  },
];

export const libraryLoops = [
  { name: 'Dusty kit 01', tempo: 92, key: '', fits: true },
  { name: 'Felt piano, falling', tempo: 90, key: W.aMinor, fits: true },
  { name: 'Sub bass walk', tempo: 92, key: W.aMinor, fits: true },
  { name: 'Tape choir', tempo: 100, key: 'C major', fits: false, paid: true },
  { name: 'Nylon guitar pick', tempo: 110, key: 'D minor', fits: false },
  { name: 'Brushed snare roll', tempo: 76, key: '', fits: false, paid: true },
];

export const broughtFiles = [
  { file: 'Harbour Lights - Vocals.wav', stem: 'vox' },
  { file: 'Harbour Lights - Drums.wav', stem: 'drm' },
  { file: 'Harbour Lights - Bass.wav', stem: 'bas' },
  { file: 'Harbour Lights - Guitar.wav', stem: 'oth' },
  { file: 'Harbour Lights - Keys.wav', stem: 'oth' },
];

export const devices = {
  mic: 'MacBook Pro Microphone',
  interface: 'Scarlett 2i2, input 2',
  speakers: 'MacBook Pro Speakers',
  wired: 'Wired headphones',
  bluetooth: 'AirPods Pro (Bluetooth)',
};

// The twelve key notes of the key menu.
export const keyNames = ['A', 'B♭', 'B', 'C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭'];

// Play and Arrange: the song's sections.
export const sections = [
  { name: W.sectionIntro, from: 1, to: 5 },
  { name: W.sectionVerse, from: 5, to: 9 },
  { name: W.sectionChorus, from: 9, to: 13 },
  { name: W.sectionOutro, from: 13, to: 17 },
];

// What someone typed into the + Effect search: part of an effect's usual name.
export const typedEffect = 'comp';
