// Numbers shared with the C++ engine (wasm/engine/include/sattari_engine.h). Keep in step
// with that header: wasm/engine/test/compare.mjs fails if the mirror size disagrees.
export const LIMITS = {
  tracks: 32,
  returns: 2,
  slots: 8,
  clips: 2048,
  sources: 128,
  envelopes: 4096,
  chunk: 32768, // frames in one window of a chunked source
  editFade: 0.008, // seconds
  tempoPoints: 64,
  queue: 4096,
  limiterLatency: 64,
  echoFrames: 32768,
  instruments: 4, // 0 = pads, 1..3 = synths
  racks: 256, // effects of the rack held at once
};

export const CMD = {
  play: 1, // x = samples of pre-roll run unheard first (from stopped), a = blocks of it a call
  stop: 2,
  seek: 3, // x = beats
  loop: 4, // a = on, x = start beat, y = end beat
  tempoBegin: 5,
  tempoPoint: 6, // x = beat, y = bpm
  tempoEnd: 7,
  signature: 8, // a = beats in a bar, b = note value; c = 1: a change at quarter note x
  trackParam: 10, // a = chain, b = TRACK.*, x = value
  insertSet: 11, // a = chain, b = slot, c = FX.*
  insertParam: 12, // a = chain, b = slot, c = parameter, x = value
  clipSet: 20, // a = clip, b = track, c = source, x = start beat, y = first frame, z = frames
  clipGain: 21,
  clipClear: 22,
  clipEdit: 23, // a = clip: crossfade from what it played to what it plays next
  clipRate: 24, // a = clip, x = source frames per output frame
  clipPan: 25, // a = clip, x = -1..1 (Web Audio panner law)
  clipEnv: 26, // a = clip, b = LANE.*, c = envelope or -1
  trackEnv: 27, // a = track, b = TRACK_LANE.*, c = envelope or -1
  insertEnv: 28, // a = chain, b = slot, c = envelope or -1, x = parameter
  sourceValid: 30, // a = source, x = frames ready
  drumParam: 40, // a = DRUM.*, x = value
  masterParam: 50, // a = MASTER.*, x = value
  inst: 60, // a = instrument, b = SAT_I_* (wasm/dsp/src/inst_api.h), c = packed a and b
  arm: 70, // a = track, b = input channels, c = 0 off, 1 through effects, 2 direct
  click: 71, // a = on, x = level
  record: 72, // x = beat, y = input frames late, z = count-in beats
  recordStop: 73, // x = beat, or < 0 for now
};

/** TRACK.source values: what a track plays. */
export const SOURCE = { clips: 0, drums: 1, instrument: (index) => 2 + index };
/** The one instrument command the page side sends by itself. */
export const INST_SOURCE_VALID = 50;

export const TRACK = {
  gainDb: 0,
  pan: 1,
  mute: 2,
  solo: 3,
  send1: 4,
  send2: 5,
  source: 6,
  gain: 7, // linear
  balance: 8, // -1..1: turns the far side down, the near side stays
};
export const LANE = { fadeIn: 0, fadeOut: 1, volume: 2, pan: 3, cutoff: 4 };
export const TRACK_LANE = { gain: 0, pan: 1 };
export const MASTER = { gainDb: 0, ceilingDb: 1, limiter: 2 };
export const FX = { none: 0, gain: 1, eq: 2, echo: 3, latency: 4, tuner: 5, rack: 6, shape: 7 };
/** sat_rack_type (wasm/dsp/src/fx_api.h). */
export const RACK = {
  eq: 1,
  compressor: 2,
  gate: 3,
  deesser: 4,
  echo: 5,
  reverb: 6,
  saturation: 7,
  width: 8,
  transient: 9,
  limiter: 10,
  loudness: 11,
  chorus: 12,
  doubler: 13,
  autopitch: 14,
  amp: 20,
  cabinet: 21,
};
/** A player's own amp model. Only sattari-engine-models.wasm has it, so it is not in RACK,
 *  which is what every engine file knows (mix/engineHas.js). */
export const MODEL_RACK = 22;
/** `insertParam`'s parameter number that bypasses a rack effect. */
export const BYPASS = -1;
export const MASTER_CHAIN = 34;
export const EQ = { bell: 0, lowShelf: 1, highShelf: 2, highPass: 3, lowPass: 4 };
export const DRUM = { swing: 2, steps: 3, level: 4, clear: 5, cell: 1000 };
export const TUNER = { key: 0, scale: 1, delay: 2, feel: 3, bypass: 4 };
/** The chain number of return 0 or 1. */
export const returnChain = (index) => LIMITS.tracks + index;

/** Places in the state mirror (an array of doubles). */
export const M = {
  seq: 0,
  frame: 1,
  posSamples: 2,
  posBeats: 3,
  playing: 4,
  bpm: 5,
  latency: 6,
  droppedBlocks: 7,
  droppedFrames: 8,
  queueFull: 9,
  lateCommands: 10,
  commands: 11,
  masterPeakL: 12,
  masterPeakR: 13,
  masterRms: 14,
  limiterGain: 15,
  sigNum: 16,
  sigDen: 17,
  loopOn: 18,
  drumStep: 19,
  drumHits: 20,
  compClamped: 21,
  loopWraps: 22,
  fxRefused: 23,
  inputPeak: 24,
  recState: 25, // 0 off, 1 counting in, 2 waiting for its beat, 3 recording
  recFrames: 26,
  recLost: 27,
  countIn: 28, // frames
  take: 29,
  bar: 30, // at the position, from 1
  barBeat: 31, // the quarter note that bar began on
  chains: 32,
  size: 32 + 2 * 34,
};

/** One command as the eight numbers the engine takes: frame, type, a, b, c, x, y, z. */
export const command = (frame, type, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0) => [
  frame,
  type,
  a,
  b,
  c,
  x,
  y,
  z,
];

/** An instrument command (`cmd`, its own `a` and `b`) as an engine command. */
export const instrumentCommand = (frame, instrument, cmd, a = 0, b = 0, x = 0, y = 0, z = 0) =>
  command(frame, CMD.inst, instrument, cmd, (a + 1) * 4096 + b, x, y, z);

/** Bar, beat and sixteenth (all from 1) for a position in quarter notes and one signature. */
export function barsAndBeats(quarterNotes, sigNum = 4, sigDen = 4) {
  const beat = (Math.max(0, quarterNotes) * sigDen) / 4;
  const whole = Math.floor(beat + 1e-9);
  return {
    bar: Math.floor(whole / sigNum) + 1,
    beat: (whole % sigNum) + 1,
    sixteenth: Math.floor((beat - whole) * 4 + 1e-9) + 1,
  };
}
