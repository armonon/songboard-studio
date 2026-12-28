// The voice sounds the approved pictures name under Sound (menu_sound): each is a chain of the
// rack's effects, in the order the voice goes through them. Every effect a sound puts in a chain
// remembers it (`from`), so the sound's name stays with the chain when the project is saved.
//
// The numbers here are first choices made on paper. Nobody has listened to them.
import { W } from '../mock/words.js';
import { newEffect } from '../mix/effects.js';

const fx = (name, values, on) => ({ name, values, on });
const clean = fx('cleanUp', { cutRumble: 1, startsAt: -50 });
const tune = fx('autoPitch', {});
const squash = fx('squash', { startsAt: -18, ratio: 3 });

export const SOUNDS = [
  {
    id: 'clean',
    name: W.cleanVocal,
    hint: W.cleanVocalHint,
    chain: [
      clean,
      tune,
      fx('tone', { low: -2, high: 1.5 }),
      squash,
      fx('reverb', { amount: 16, length: 1.6 }),
    ],
  },
  {
    id: 'warm',
    name: W.warmVocal,
    hint: W.warmVocalHint,
    chain: [
      clean,
      tune,
      fx('tone', { low: 3, lowBelow: 220, high: -1 }),
      squash,
      fx('reverb', { amount: 14, length: 0.9 }),
    ],
  },
  {
    id: 'bright',
    name: W.brightVocal,
    hint: W.brightVocalHint,
    chain: [
      clean,
      tune,
      fx('tone', { low: -2, high: 4, highAbove: 8000 }),
      squash,
      fx('echo', { amount: 12, division: 3, repeats: 2 }),
    ],
  },
  {
    id: 'room',
    name: W.bigRoom,
    hint: W.bigRoomHint,
    chain: [
      clean,
      tune,
      fx('tone', { low: -2, high: 1 }),
      squash,
      fx('reverb', { amount: 34, length: 3.6 }),
    ],
  },
  {
    id: 'telephone',
    name: W.telephone,
    hint: W.telephoneHint,
    paid: true, // the picture marks it; nothing is charged or locked
    chain: [
      clean,
      tune,
      fx('tone', { mid: 4, midAt: 1500, cutBelow: 400, cutAbove: 3400 }),
      squash,
    ],
  },
  { id: 'none', name: W.noEffects, hint: W.noEffectsHint, chain: [] },
];

export const soundById = (id) => SOUNDS.find((s) => s.id === id);

/**
 * The chain a sound makes. An Auto Pitch already in the chain stays as the person set it (its
 * switch, Amount and Speed), if the sound has one.
 */
export function soundChain(id, before = []) {
  const own = before.find((e) => e.fx === 'autoPitch');
  return soundById(id).chain.map(({ name, values, on }) => ({
    ...(name === 'autoPitch' && own ? own : newEffect(name, values, on ?? true)),
    from: id,
  }));
}

/** Which sound a chain came from, or null when it was built by hand or is empty. */
export const soundOfChain = (chain) =>
  soundById(chain.find((e) => e.from)?.from)?.id ?? (chain.length ? null : 'none');
