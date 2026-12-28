// The amp as an effect of a track's chain, in the shape the Mix screen's effects have
// (../mix/effects.js): { name, start, racks(values) }, and the cabinet as another.
//
// This file imports nothing from Mix, so Mix can add `GUITAR_EFFECTS` to its own table.
import { W } from '../mock/words.js';
import catalog from './ampCatalog.json';
import modelCatalog from './modelCatalog.json';

const AMP = catalog.find((t) => t.id === 'amp');
const CABINET = catalog.find((t) => t.id === 'cabinet');
const MODEL = modelCatalog.find((t) => t.id === 'model');

/** { controlId: value } into { paramIndex: value } for one catalogue entry. */
function params(type, wanted) {
  const out = {};
  for (const [id, value] of Object.entries(wanted)) {
    const index = type.params.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`${type.name} has no control called ${id}.`);
    out[index] = value;
  }
  return out;
}

const choices = (type, id) => type.params.find((p) => p.id === id).choices.split('|');

/** The four amps and the four cabinets, in the order of their numbers. */
export const AMPS = choices(AMP, 'voice');
export const CABINETS = choices(CABINET, 'type');

/** Rack type numbers (wasm/dsp/src/fx_api.h). */
export const AMP_TYPE = AMP.type;
export const CABINET_TYPE = CABINET.type;
/** Delay the amp adds, in samples, at any sample rate. The cabinet adds none. */
export const AMP_LATENCY = AMP.latency;

const named = (type, id) => type.params.find((p) => p.id === id).name;

/**
 * The guitar's own words, as the rack names its controls (ampCatalog.json). They are not in the
 * words file yet; Level is.
 */
export const GUITAR_WORDS = {
  ampKind: named(AMP, 'voice'),
  gain: named(AMP, 'gain'),
  bass: named(AMP, 'bass'),
  middle: named(AMP, 'middle'),
  treble: named(AMP, 'treble'),
  bright: named(AMP, 'bright'),
  cabinet: CABINET.name,
  microphone: named(CABINET, 'mic'),
  // A player's own amp, loaded from a file.
  input: named(MODEL, 'input'),
  ownAmp: 'Load your own amp',
  builtIn: 'Built-in amp',
  reading: 'Reading the file',
  loudness: 'Loudness {}',
  nextPlay: 'You will hear it from the next time you press Play.',
  notHere: 'This amp is not on this device. The built-in amp is playing.',
  otherRate: 'Made for {} kHz. This song runs at {} kHz, so it will sound different.',
};

// A control a screen draws for an effect: a slider, or a choice from a list. `as` says how the
// value reads: 'ten' 0 to 10, 'db' decibels, 'part' 0 to 1 shown as a percentage.
const slider = (key, label, min, max, step, as) => ({
  kind: 'slider',
  key,
  label,
  min,
  max,
  step,
  as,
});
const choice = (key, label, list) => ({ kind: 'choice', key, label, choices: list });
const ten = (key) => slider(key, GUITAR_WORDS[key], 0, 10, 0.1, 'ten');

/**
 * Amp and Cabinet are two effects, so a cabinet can follow something else (a player's own amp
 * model) and an amp can go without one. `shows` is what a screen draws: `main` always, `more`
 * under More.
 */
export const GUITAR_EFFECTS = {
  amp: {
    name: W.amp,
    usual: W.usualAmp,
    // `gain` and `bright` are the two controls the Record card shows; the rest are for Mix.
    start: { amp: 0, gain: 4, level: 0, bright: 5, bass: 5, middle: 5, treble: 5 },
    shows: {
      main: [
        ten('gain'),
        slider('level', W.level, -24, 12, 0.5, 'db'),
        // "Load your own amp" is drawn (mix/ChainFold.jsx, LoadAmp and OwnAmp) but has no
        // approved picture, so it is not offered yet. To offer it, add here:
        //   { kind: 'load', key: 'model', label: GUITAR_WORDS.ownAmp, accept: '.nam' },
      ],
      more: [
        ten('bright'),
        ten('bass'),
        ten('middle'),
        ten('treble'),
        choice('amp', GUITAR_WORDS.ampKind, AMPS),
      ],
    },
    // With a player's own amp loaded: its name and loudness, how hard it is driven, Level,
    // and the way back. The built-in amp's tone controls do not act on it and are not shown.
    own: {
      main: [
        { kind: 'own', key: 'model', back: GUITAR_WORDS.builtIn },
        { ...slider('input', GUITAR_WORDS.input, -24, 24, 0.5, 'db'), def: 0 },
        slider('level', W.level, -24, 12, 0.5, 'db'),
      ],
    },
    // With a player's own amp (`model`: { id, name }, the file itself is in modelStore.js)
    // the model plays in the amp's place, at the same Level. `or` is what plays where the
    // model cannot: the file is not on this device, or the player has no model code loaded.
    racks: (v) => {
      const amp = {
        type: AMP.type,
        params: params(AMP, {
          voice: v.amp,
          gain: v.gain,
          bass: v.bass,
          middle: v.middle,
          treble: v.treble,
          bright: v.bright,
          output: v.level ?? 0,
        }),
      };
      if (!v.model) return [{ part: 'amp', ...amp }];
      return [
        {
          part: 'amp',
          type: MODEL.type,
          params: params(MODEL, { input: v.input ?? 0, output: v.level ?? 0, evenLevel: 1 }),
          model: v.model.id,
          or: amp,
        },
      ];
    },
  },
  cabinet: {
    name: GUITAR_WORDS.cabinet,
    start: { cabinet: 0, microphone: 0.35 },
    shows: {
      main: [choice('cabinet', GUITAR_WORDS.cabinet, CABINETS)],
      more: [slider('microphone', GUITAR_WORDS.microphone, 0, 1, 0.05, 'part')],
    },
    racks: (v) => [
      {
        part: 'cabinet',
        type: CABINET.type,
        params: params(CABINET, { type: v.cabinet, mic: v.microphone }),
      },
    ],
  },
};

/** The order they are offered in, on a guitar track. */
export const GUITAR_ORDER = ['amp', 'cabinet'];

export const ampCatalog = catalog;
