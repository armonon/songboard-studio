// The effects as the Mix screen names them, and what each one is in the rack. A track's chain
// is a list of { id, fx, on, values }; `values` holds only the few controls the screen shows.
import { W } from '../mock/words.js';
import catalog from '../fx/catalog.json';
import { GUITAR_EFFECTS, GUITAR_ORDER } from '../guitar/guitarEffects.js';

const byId = (id) => catalog.find((t) => t.id === id);

/** { controlId: value } for one rack type into { paramIndex: value }. */
function params(typeId, wanted) {
  const type = byId(typeId);
  const out = {};
  for (const [id, value] of Object.entries(wanted)) {
    const index = type.params.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`${type.name} has no control called ${id}.`);
    out[index] = value;
  }
  return out;
}

const rack = (typeId, wanted) => ({ type: byId(typeId).type, params: params(typeId, wanted) });

export const DIVISIONS = byId('echo')
  .params.find((p) => p.id === 'division')
  .choices.split('|');

// Auto Pitch's Speed, 0 to 100 %, as the module's milliseconds: 100 % moves a note at once.
export const speedMs = (percent) => 200 * ((100 - percent) / 100) ** 2;

export const EFFECTS = {
  // The guitar's amp and cabinet (chat C2). They bring their own controls (`shows`).
  ...GUITAR_EFFECTS,
  autoPitch: {
    name: W.autoPitch,
    usual: W.usualAutoPitch,
    start: { amount: 70, speed: 88 },
    // `song` is { tonic, mode } from the project: without a key there is nothing to move to.
    racks: (v, song) =>
      song
        ? [
            {
              part: 'tune',
              ...rack('autopitch', {
                key: song.tonic,
                scale: song.mode === 'major' ? 0 : 1,
                amount: v.amount,
                speed: speedMs(v.speed),
                delay: 0,
              }),
            },
          ]
        : [],
  },
  cleanUp: {
    name: W.cleanUp,
    usual: W.usualCleanUp,
    start: { cutRumble: 1, gate: 1, startsAt: -50 },
    racks: (v) => [
      {
        part: 'gate',
        ...rack('gate', {
          threshold: v.startsAt,
          range: v.gate ? 30 : 0,
          lookahead: 0,
          hold: 80,
          release: 160,
        }),
      },
      { part: 'cut', ...rack('eq', { hpf: v.cutRumble ? 80 : 20 }) },
    ],
  },
  tone: {
    name: W.tone,
    usual: W.usualTone,
    start: { low: 0, mid: 0, high: 0, lowBelow: 120, midAt: 1200, highAbove: 6000 },
    racks: (v) => [
      {
        part: 'eq',
        ...rack('eq', {
          lowShelfFreq: v.lowBelow,
          lowShelfGain: v.low,
          f2: v.midAt,
          g2: v.mid,
          highShelfFreq: v.highAbove,
          highShelfGain: v.high,
          // Only a sound that asks for them (Telephone).
          ...(v.cutBelow && { hpf: v.cutBelow }),
          ...(v.cutAbove && { lpf: v.cutAbove }),
        }),
      },
    ],
  },
  squash: {
    name: W.squash,
    usual: W.usualSquash,
    start: { startsAt: -18, ratio: 3, attack: 10, release: 120 },
    racks: (v) => [
      {
        part: 'comp',
        ...rack('compressor', {
          threshold: v.startsAt,
          ratio: v.ratio,
          attack: v.attack,
          release: v.release,
        }),
      },
    ],
  },
  softenS: {
    name: W.softenS,
    usual: W.usualSoftenS,
    start: { amount: 40 },
    racks: (v) => [
      { part: 'deess', ...rack('deesser', { threshold: -32, range: v.amount * 0.16 }) },
    ],
  },
  echo: {
    name: W.echo,
    usual: W.usualEcho,
    start: { amount: 20, division: 3, repeats: 3 },
    racks: (v) => [
      {
        part: 'echo',
        ...rack('echo', {
          mix: v.amount / 100,
          division: v.division,
          feedback: v.repeats <= 1 ? 0 : 0.1 ** (1 / v.repeats),
        }),
      },
    ],
  },
  reverb: {
    name: W.reverb,
    usual: null,
    start: { amount: 22, length: 1.8 },
    racks: (v) => [{ part: 'verb', ...rack('reverb', { mix: v.amount / 100, decay: v.length }) }],
  },
  widen: {
    name: W.widen,
    usual: W.usualWiden,
    paid: true,
    start: { amount: 30 },
    racks: (v) => [
      { part: 'width', ...rack('width', { width: 1 + v.amount / 100, spread: v.amount / 200 }) },
    ],
  },
};

/** The order of the + Effect menu. */
export const EFFECT_ORDER = ['squash', 'tone', 'echo', 'reverb', 'softenS', 'cleanUp', 'widen'];
/** Offered first, on a guitar track only. */
export { GUITAR_ORDER };

/** The + Effect menu for a track: Amp and Cabinet on a guitar, Auto Pitch on a voice without it. */
export const effectsFor = (track) =>
  track.stem === 'vox' && !track.chain.some((e) => e.fx === 'autoPitch')
    ? ['autoPitch', ...EFFECT_ORDER]
    : track.stem === 'gtr'
      ? [...GUITAR_ORDER, ...EFFECT_ORDER]
      : EFFECT_ORDER;

/** What a chain's effect is, or null for one this version does not know (a newer project). */
export const effectOf = (fx) => (Object.hasOwn(EFFECTS, fx) ? EFFECTS[fx] : null);

/** The squash amount is how far down it starts: 100% is -48 dB. */
export const squashAmount = (values) => Math.round((-values.startsAt / 48) * 100);
export const squashStart = (amount) => -0.48 * amount;

export function newEffect(fx, values = {}, on = true) {
  // Saved with the project, so it must not repeat after a reload.
  const id = `${fx}-${Math.random().toString(36).slice(2, 8)}`;
  return { id, fx, on, values: { ...EFFECTS[fx].start, ...values } };
}
