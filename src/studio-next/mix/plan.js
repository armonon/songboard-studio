// A session into what the sound needs (see mixCore.js). This is the seam: a different engine
// only has to read this.
import { effectOf } from './effects.js';

export function buildPlan(session, { dry = false, only = null, masterDb, finish = null } = {}) {
  const tracks = only ? session.tracks.filter((t) => only.includes(t.id)) : session.tracks;
  const solo = !only && tracks.some((t) => t.solo);
  return {
    bpm: session.tempo,
    masterDb: masterDb ?? session.master.level,
    finish,
    tracks: tracks.map((t) => ({
      id: t.id,
      levelDb: t.level,
      pan: t.pan,
      // A named export keeps a muted track's sound; a solo is only for listening.
      audible: only ? true : !t.mute && (!solo || t.solo),
      racks: dry
        ? []
        : t.chain.flatMap((effect) =>
            // An effect this version does not know is left out of the sound, not a crash.
            (effectOf(effect.fx)?.racks(effect.values, session.pitchKey) ?? []).map(
              ({ part, ...rack }) => ({
                key: `${effect.id}:${part}`,
                bypass: !effect.on,
                ...rack,
              })
            )
          ),
    })),
  };
}
