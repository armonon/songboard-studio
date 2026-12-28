// Amp models (effect 22) in a chain, for the engine's players. A rack entry names its model:
//   { type: 22, key, params, bypass, model: id, or: { type, params } }
// `or` (the built-in amp) is what plays while the model cannot. `models(ids)` is given by the
// screen's side and answers { id: { head, weights } } for those on this device; the files are
// kept there, not in the project.
import { MODEL_RACK } from './engineProtocol.js';

export const modelIdsOf = (racks) => [
  ...new Set(racks.filter((r) => r.type === MODEL_RACK && r.model).map((r) => r.model)),
];

/** The chain as it is to be played; `use(rack)` says whether its model plays now. A model has
 *  a key of its own, so another model is another effect and never a change under the sound. */
export const withStandIns = (racks, use) =>
  racks.flatMap((r) => {
    if (r.type !== MODEL_RACK) return [r];
    if (r.model && use(r)) return [{ ...r, key: `${r.key}:${r.model}` }];
    return r.or ? [{ ...r.or, key: r.key, bypass: r.bypass }] : [];
  });

const text = new TextEncoder();
/** The message that gives effect `handle` its model. */
export const modelMessage = (handle, { head, weights }) => ({
  type: 'rackModel',
  handle,
  head: text.encode(head),
  weights,
});

export const MODEL_FAILED = 'The amp model could not be loaded, so the built-in amp plays.';
