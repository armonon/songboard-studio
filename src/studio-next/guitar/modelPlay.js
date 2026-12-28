// What a player or an export needs to know about the amp models in a plan or a session.
import { MODEL_TYPE } from './modelModule.js';
import { forAudio } from './modelStore.js';

/** The ids of the amp models a plan names. */
export const modelIds = (plan) => [
  ...new Set(
    plan.tracks.flatMap((t) =>
      t.racks.filter((r) => r.type === MODEL_TYPE && r.model).map((r) => r.model)
    )
  ),
];

/** The ids of the amp models a session's chains name. */
export const sessionModelIds = (session) => [
  ...new Set(
    (session?.tracks ?? []).flatMap((t) =>
      (t.chain ?? []).map((e) => e.values?.model?.id).filter(Boolean)
    )
  ),
];

/** Those of `ids` that are on this device, as the audio side takes them: { id: {...} }. */
export async function modelsHere(ids, bank, sampleRate) {
  const found = await Promise.all(ids.map((id) => bank.get(id)));
  return Object.fromEntries(found.filter(Boolean).map((m) => [m.id, forAudio(m, sampleRate)]));
}

/**
 * The plan with every amp model played by what stands in for it (the built-in amp): for a
 * player that cannot take a model now.
 */
export const withoutModels = (plan) => ({
  ...plan,
  tracks: plan.tracks.map((t) => ({
    ...t,
    racks: t.racks.flatMap((r) => {
      if (r.type !== MODEL_TYPE) return [r];
      return r.or ? [{ ...r.or, key: r.key, bypass: r.bypass }] : [];
    }),
  })),
});
