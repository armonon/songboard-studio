// The numbers of wasm/dsp/src/inst_api.h, for the page. instrumentProtocol.test.js reads the
// header and fails if the two differ.
export const TYPE = { pads: 0, synth: 1 };

export const CMD = {
  PARAM: 1,
  PAD_PARAM: 2,
  KIT: 3,
  PAD_SAMPLE: 4,
  PRESET: 5,
  PAD_SOUND: 6,
  STEP: 10,
  PATTERN_STEPS: 11,
  PATTERN_CLEAR: 12,
  CHAIN: 13,
  STYLE: 14,
  NOTES_CLEAR: 20,
  NOTE: 21,
  NOTES_LOOP: 22,
  NOTE_ON: 30,
  NOTE_OFF: 31,
  ALL_OFF: 32,
  TEMPO_BEGIN: 40,
  TEMPO_POINT: 41,
  TEMPO_END: 42,
  SOURCE_VALID: 50,
};

export const P = {
  LEVEL_DB: 0,
  LIMITER: 1,
  SWING: 2,
  SEQUENCE: 3,
  SEED: 4,
  KEY: 5,
  SCALE: 6,
  SCALE_LOCK: 7,
  CHORD: 8,
  PITCHED_PAD: 9,
  TUNING_HZ: 10,
  WAVE1: 20,
  WAVE2: 21,
  OSC2_SEMIS: 22,
  OSC2_CENTS: 23,
  MIX: 24,
  CUTOFF_HZ: 25,
  RESONANCE: 26,
  ENV_AMOUNT: 27,
  KEYTRACK: 28,
  AMP_A: 29,
  AMP_D: 30,
  AMP_S: 31,
  AMP_R: 32,
  FIL_A: 33,
  FIL_D: 34,
  FIL_S: 35,
  FIL_R: 36,
  GLIDE_S: 37,
  MONO: 38,
};

export const PAD = {
  LEVEL_DB: 0,
  PAN: 1,
  PITCH: 2,
  DECAY: 3,
  CHOKE: 4,
  ATTACK_S: 5,
  RELEASE_S: 6,
  HELD: 7,
};

export const R = {
  STEP: 0,
  PATTERN: 1,
  HITS: 2,
  VOICES: 3,
  STOLEN: 4,
  REFUSED: 5,
  LATE: 6,
  REDUCTION: 7,
  PEAK: 8,
  DROPPED_EVENTS: 9,
};

export const LIMITS = {
  pads: 16,
  patterns: 16,
  steps: 64,
  chain: 64,
  notes: 2048,
  sources: 32,
  padNote: 36,
};

// The 16 pads as the approved picture names them (make_pads), from the bottom row up: the
// index is the pad. Glossary words; they move to the words file when the screen is built.
export const PAD_NAMES = [
  'Kick',
  'Snare',
  'Hat',
  'Open hat',
  'Clap',
  'Rim',
  'Low tom',
  'Tom',
  'Ride',
  'Crash',
  'Shaker',
  'Cowbell',
  'Conga',
  'Block',
  'Tambourine',
  'Snap',
];
// Computer keys for pads 0..15, as the picture shows them.
export const PAD_KEYS = 'ZXCVASDFQWER1234';
export const KIT_NAMES = ['Round', 'Tight', 'Dusty'];
export const PRESET_NAMES = [
  'Round bass',
  'Sub bass',
  'Pluck bass',
  'Soft keys',
  'Bright keys',
  'Warm pad',
  'Lead',
];
export const STYLE_NAMES = [
  'Four on the floor',
  'Boom bap',
  'Trap',
  'Pop',
  'Breakbeat',
  'Half time',
];

export const KEY_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
// The order of the tuner's scales (sattari_dsp.h), so one project key serves both.
export const SCALES = [
  { name: 'major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { name: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: 'lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'locrian', steps: [0, 1, 3, 5, 6, 8, 10] },
  { name: 'harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'melodic minor', steps: [0, 2, 3, 5, 7, 9, 11] },
  { name: 'major pentatonic', steps: [0, 2, 4, 7, 9] },
  { name: 'minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'blues', steps: [0, 3, 5, 6, 7, 10] },
];

/** One command for the instrument: [cmd, a, b, x, y, z]. */
export const command = (cmd, a = 0, b = 0, x = 0, y = 0, z = 0) => [cmd, a, b, x, y, z];
export const stepCommand = (pattern, step, pad, velocity, chance = 1) =>
  command(CMD.STEP, pattern, pad * LIMITS.steps + step, velocity, chance);
export const tempoCommands = (points) => [
  command(CMD.TEMPO_BEGIN),
  ...points.map(({ beat, bpm }) => command(CMD.TEMPO_POINT, 0, 0, beat, bpm)),
  command(CMD.TEMPO_END),
];
export const noteCommand = (note, beat, length, velocity = 0.8, chance = 1) =>
  command(CMD.NOTE, note, chance < 1 ? Math.round(chance * 1000) : 0, beat, length, velocity);
