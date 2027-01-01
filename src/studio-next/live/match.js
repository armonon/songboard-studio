// Line up and Match key: the studio's side of live mixing.
// The song player (wasm/dsp/src/deck_api.h) knows nothing of these. Each function here works
// out a plain move, a song beat to jump to or a number of semitones, and the set records that
// result and not the method (SET-FORMAT.md, second promise).
// The rules are the desktop product's, as read in its source on 2026-12-26.

const NOTES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 'A minor', 'F# major', 'Bb minor' -> { pitch: 0..11, minor }. null when it cannot be read. */
export function readKey(text) {
  const m = /^\s*([A-Ga-g])([#b♯♭]?)\s*(major|minor|maj|min|m)?\s*$/.exec(text ?? '');
  if (!m) return null;
  const sign = m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0;
  const minor = m[3] === 'minor' || m[3] === 'min' || m[3] === 'm';
  return { pitch: (NOTES[m[1].toUpperCase()] + sign + 12) % 12, minor };
}

// A minor key sounds well with the major key three semitones above it, so keys are compared
// by that major key.
const homeOf = (key) => (key.pitch + (key.minor ? 3 : 0)) % 12;
// To the nearest way round: -6..+5.
const fold = (n) => ((((n + 6) % 12) + 12) % 12) - 6;

/**
 * How far to move a song so that its key goes with the other's.
 * Returns { semitones, exact } or null when either key is unknown.
 *   exact      semitones to the very same key (-6..+5)
 *   semitones  the smallest move that lands on the same key or on one a fifth away, which
 *              also goes with it. Never more than 2 either way.
 */
export function keyMove(songKey, targetKey) {
  const song = typeof songKey === 'string' ? readKey(songKey) : songKey;
  const target = typeof targetKey === 'string' ? readKey(targetKey) : targetKey;
  if (!song || !target) return null;
  const exact = fold(homeOf(target) - homeOf(song));
  let semitones = exact;
  for (const other of [fold(exact + 7), fold(exact - 7)]) {
    if (Math.abs(other) < Math.abs(semitones)) semitones = other;
  }
  return { semitones, exact };
}

/** Do the two keys go together as they now sound? Each song: { key, semitones }. */
export function keysMatch(a, b) {
  const ka = readKey(a.key);
  const kb = readKey(b.key);
  if (!ka || !kb) return false;
  const apart = fold(homeOf(ka) + (a.semitones ?? 0) - homeOf(kb) - (b.semitones ?? 0));
  return apart === 0 || Math.abs(apart) === 5;
}

/**
 * Which song moves: the quieter one, so the one the room is hearing stays put.
 * levels are what each song adds to the output (level and blend together). Ties move song 2.
 */
export function quieter(levelOne, levelTwo) {
  return levelOne < levelTwo ? 0 : 1;
}

/**
 * Line up: the song beat the moving song should jump to so that its bars fall on the
 * leader's. It moves by the least it can: less than half a bar either way.
 *   mover, leader: { songBeat, beatsPerBar, steady }
 * Returns { songBeat, by } (by = beats moved, + is forward), or null when Line up cannot be
 * done: a song whose beat is not steady has no bars to line up.
 * When the two songs count differently (3 against 4) only the beats are lined up.
 */
export function lineUpBeat(mover, leader) {
  if (mover.steady === false || leader.steady === false) return null;
  const same = mover.beatsPerBar === leader.beatsPerBar;
  const span = same ? mover.beatsPerBar : 1;
  const apart = leader.songBeat - mover.songBeat;
  const by = apart - span * Math.round(apart / span);
  return { songBeat: mover.songBeat + by, by };
}

/**
 * What to tell the player about the two songs. Each: { bpm (as it now plays), songBeat,
 * beatsPerBar, steady }. Returns:
 *   { linedUp: true }
 *   { linedUp: false, faster: 0|1, bpm }      song `faster` is that many BPM faster
 *   { linedUp: false, beatsApart }            same tempo, bars that many beats apart
 * The desktop's bounds: tempo within 0.1 BPM, beats within 20 ms, the same beat of the bar.
 */
export function lineUpReading(one, two) {
  const tempoApart = one.bpm - two.bpm;
  if (Math.abs(tempoApart) > 0.1) {
    return { linedUp: false, faster: tempoApart > 0 ? 0 : 1, bpm: Math.abs(tempoApart) };
  }
  const same = one.beatsPerBar === two.beatsPerBar;
  const span = same ? one.beatsPerBar : 1;
  const apart = two.songBeat - one.songBeat;
  const off = apart - span * Math.round(apart / span);
  const seconds = (Math.abs(off) * 60) / one.bpm;
  if (seconds <= 0.02) return { linedUp: true };
  return { linedUp: false, beatsApart: Math.round(Math.abs(off) * 10) / 10 };
}

/**
 * How a song counts against the shared tempo: 1, or 2 or 0.5 when its beat is really nearer
 * to double or half of it. A song read as 170 then plays along with one read as 86 almost
 * untouched, where one tempo for both would play it at half speed.
 */
export function tempoTimes(songBpm, sharedBpm) {
  const away = (times) => Math.abs(Math.log2((sharedBpm * times) / songBpm));
  return [2, 0.5].reduce((best, times) => (away(times) < away(best) - 1e-9 ? times : best), 1);
}
