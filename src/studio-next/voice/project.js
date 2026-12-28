// The voice tools on the shell's project document, for the Record screen and anything else
// that does not go through Mix. A track's effects are in `doc.mix.tracks[id].chain`, which is
// what Mix shows and what is played and exported, so a change made here is the same change.
import { newEffect } from '../mix/effects.js';
import { soundChain, soundOfChain } from './sounds.js';

export const chainOf = (doc, trackId) => doc.mix?.tracks?.[trackId]?.chain ?? [];

function withChain(doc, trackId, chain) {
  const tracks = doc.mix?.tracks ?? {};
  return {
    ...doc,
    mix: { ...doc.mix, tracks: { ...tracks, [trackId]: { ...tracks[trackId], chain } } },
  };
}

export const soundOf = (doc, trackId) => soundOfChain(chainOf(doc, trackId));

export const withSound = (doc, trackId, soundId) =>
  withChain(doc, trackId, soundChain(soundId, chainOf(doc, trackId)));

export const autoPitchOn = (doc, trackId) =>
  chainOf(doc, trackId).some((e) => e.fx === 'autoPitch' && e.on);

/** The Auto Pitch switch. A chain without it gets it after Clean up, or first. */
export function withAutoPitch(doc, trackId, on) {
  const chain = chainOf(doc, trackId);
  if (chain.some((e) => e.fx === 'autoPitch')) {
    return withChain(
      doc,
      trackId,
      chain.map((e) => (e.fx === 'autoPitch' ? { ...e, on } : e))
    );
  }
  if (!on) return doc;
  const at = chain.findIndex((e) => e.fx === 'cleanUp') + 1;
  return withChain(doc, trackId, [
    ...chain.slice(0, at),
    newEffect('autoPitch'),
    ...chain.slice(at),
  ]);
}
