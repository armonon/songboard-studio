// A guitar track's chain: made from a Sound, edited, and turned into units of the rack.
// A chain is the Mix screen's list of { id, fx, on, values }, so Mix shows and edits it as it
// does any other. Every function here returns a new chain and leaves its argument alone.
import { EFFECTS as MIX_EFFECTS } from '../mix/effects.js';
import fxCatalog from '../fx/catalog.json';
import { AMP_LATENCY, AMP_TYPE, GUITAR_EFFECTS } from './guitarEffects.js';
import { SOUNDS } from './sounds.js';

/** Mix's effects and Amp together. */
export const EFFECTS = { ...MIX_EFFECTS, ...GUITAR_EFFECTS };

/** The engine has this many rack slots on a track. */
export const SLOTS = 8;

const randomId = (fx) => `${fx}-${Math.random().toString(36).slice(2, 8)}`;

/** A fresh chain for a Sound. `makeId(fx)` names each effect; saved with the project. */
export function soundChain(sound, makeId = randomId) {
  const found = SOUNDS[sound];
  if (!found) throw new Error(`There is no Sound called ${sound}.`);
  return found.chain.map(({ fx, values }) => ({
    id: makeId(fx),
    fx,
    on: true,
    values: { ...EFFECTS[fx].start, ...values },
  }));
}

/** The chain's amp, or null. */
export const ampOf = (chain) => chain.find((e) => e.fx === 'amp') ?? null;

/** Gain and Bright (0 to 10), the two controls of the amp on the Record card. */
export function setAmp(chain, { gain, bright }) {
  const clamp = (x) => Math.max(0, Math.min(10, x));
  return chain.map((e) =>
    e.fx !== 'amp'
      ? e
      : {
          ...e,
          values: {
            ...e.values,
            ...(Number.isFinite(gain) ? { gain: clamp(gain) } : {}),
            ...(Number.isFinite(bright) ? { bright: clamp(bright) } : {}),
          },
        }
  );
}

function switchOne(chain, fx, on, makeId) {
  if (chain.some((e) => e.fx === fx)) return chain.map((e) => (e.fx === fx ? { ...e, on } : e));
  if (!on) return chain;
  const effect = { id: makeId(fx), fx, on: true, values: { ...EFFECTS[fx].start } };
  const before = (names) => {
    const at = chain.findIndex((e) => names.includes(e.fx));
    return at < 0 ? chain.length : at;
  };
  const amp = chain.findIndex((e) => e.fx === 'amp');
  const at =
    fx === 'cabinet' && amp >= 0
      ? amp + 1
      : fx === 'amp'
        ? before(['cabinet', 'echo', 'reverb'])
        : fx === 'cabinet'
          ? before(['echo', 'reverb'])
          : fx === 'echo'
            ? before(['reverb'])
            : chain.length;
  return [...chain.slice(0, at), effect, ...chain.slice(at)];
}

/**
 * The Amp, Echo and Reverb switches of the Record card. Switching off keeps the effect and its
 * settings; switching on one that is not there adds it with its usual settings: an amp where
 * the sound enters the echo and reverb, echo in front of a reverb, reverb last. The card's Amp
 * is the amp with its cabinet, so the two are switched together.
 */
export function switchEffect(chain, fx, on, makeId = randomId) {
  if (!EFFECTS[fx]) throw new Error(`There is no effect called ${fx}.`);
  const next = switchOne(chain, fx, on, makeId);
  return fx === 'amp' ? switchOne(next, 'cabinet', on, makeId) : next;
}

/** The chain as units of the rack, in order: { key, bypass, type, params }, as Mix's plan has them. */
export function chainRacks(chain) {
  return chain.flatMap((effect) =>
    EFFECTS[effect.fx].racks(effect.values).map(({ part, ...rack }) => ({
      key: `${effect.id}:${part}`,
      bypass: !effect.on,
      ...rack,
    }))
  );
}

/** True when the chain fits a track's rack slots in the engine. */
export const fits = (chain) => chainRacks(chain).length <= SLOTS;

const GATE = fxCatalog.find((t) => t.id === 'gate');
const LOOKAHEAD = GATE.params.findIndex((p) => p.id === 'lookahead');
const LOOKAHEAD_DEFAULT = GATE.params[LOOKAHEAD].def;
const SATURATION = fxCatalog.find((t) => t.id === 'saturation').type;
const LIMITER = fxCatalog.find((t) => t.id === 'limiter').type;

/**
 * The delay a chain adds to "Hear myself", in samples: what the playing is heard late by, on
 * top of the sound card's own round trip. An effect that is switched off still delays by the
 * same amount (the rack keeps the timing when it bypasses). Returns null when the chain holds
 * an effect whose delay this file does not know; the engine reports the real figure.
 */
export function chainLatency(chain, sampleRate) {
  let samples = 0;
  for (const rack of chainRacks(chain)) {
    if (rack.type === AMP_TYPE) samples += AMP_LATENCY;
    else if (rack.type === GATE.type)
      samples += Math.round(((rack.params[LOOKAHEAD] ?? LOOKAHEAD_DEFAULT) / 1000) * sampleRate);
    else if (rack.type === SATURATION) samples += 32;
    else if (rack.type === LIMITER) return null;
  }
  return samples;
}

/** The same in milliseconds, rounded to a tenth, for a sentence on the card. */
export function chainLatencyMs(chain, sampleRate) {
  const samples = chainLatency(chain, sampleRate);
  return samples == null ? null : Math.round((10000 * samples) / sampleRate) / 10;
}
