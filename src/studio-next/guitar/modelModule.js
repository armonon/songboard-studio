// The effects module comes as two files with the same functions:
//
//   fx/sattari-fx.wasm          the rack, for everyone.
//   fx/sattari-fx-models.wasm   the same with the amp-model code, about 3.6 times the size.
//
// The larger one is fetched only when it is needed: a project holds an amp model (effect 22),
// or someone picks a model file. Until then no byte of it is loaded.
import modelsUrl from '../fx/sattari-fx-models.wasm?url';
import { instantiateFx } from '../fx/fxModule.js';
import modelCatalog from './modelCatalog.json';

/** The amp model's entry in the catalogue (it is not in fx/catalog.json). */
export const MODEL = modelCatalog.find((t) => t.id === 'model');
export const MODEL_TYPE = MODEL.type;

/** True when a plan (mix/plan.js) or a list of rack units holds an amp model. */
export const needsModels = (plan) =>
  (plan.tracks ?? [{ racks: plan }]).some((t) => t.racks.some((r) => r.type === MODEL_TYPE));

let bytesOnce;
/** The larger module's bytes, fetched once. A failed fetch is tried again next time. */
export function fetchModelsBytes(get = fetch) {
  bytesOnce ??= get(modelsUrl)
    .then((response) => {
      if (!response.ok) throw new Error('The amp-model file could not be loaded.');
      return response.arrayBuffer();
    })
    .catch((error) => {
      bytesOnce = undefined;
      throw error;
    });
  return bytesOnce;
}

/**
 * A copy of the larger module that is not the audio thread's: for checkModel (modelFile.js)
 * when a file is dropped or picked.
 */
export async function modelsCopy(get = fetch) {
  return instantiateFx(await WebAssembly.compile(await fetchModelsBytes(get)));
}

/** Which bytes a player or an export must start its module from, for this plan. */
export const bytesFor = (plan, { base, get = fetch }) =>
  needsModels(plan) ? fetchModelsBytes(get) : base();
