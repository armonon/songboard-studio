// Whether the engine knows every effect a plan asks for. The engine is built from the rack's
// sources, but its copy of the list (engineProtocol.js, RACK) moves only when it is rebuilt;
// until then a newer effect is played and exported by the mix core.
import { RACK } from '../engine/engineProtocol.js';

const known = new Set(Object.values(RACK));

/** Thrown instead of rendering through an engine that would leave an effect out. */
export class MissingEffect extends Error {}

export const engineHas = (plan) =>
  plan.tracks.every((t) => t.racks.every((r) => known.has(r.type)));
