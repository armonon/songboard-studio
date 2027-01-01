// The set format, version 1: see SET-FORMAT.md. A set is a live performance kept as moves.
export const SET_FORMAT = 'sattari-set';
export const SET_VERSION = 1;
export const STEMS = ['vocals', 'drums', 'bass', 'other'];
export const MOVE_SPACING_FRAMES = 256;
export const BANDS = ['low', 'mid', 'high'];
/** Songs that can sound together. Sets made with two read the same as before. */
export const SIDES = 3;

// type -> the fields it must have, each with a test.
const whole = (n) => Number.isInteger(n) && n >= 0;
const side = (n) => whole(n) && n < SIDES;
const number = (n) => typeof n === 'number' && Number.isFinite(n);
const FIELDS = {
  load: { song: side, ref: whole },
  clear: { song: side },
  play: { song: side, songBeat: number },
  stop: { song: side },
  jump: { song: side, songBeat: number },
  follow: { song: side, on: (v) => typeof v === 'boolean' },
  tempo: { bpm: (n) => number(n) && n >= 20 && n <= 400 },
  key: { song: side, semitones: (n) => number(n) && n >= -12 && n <= 12 },
  stem: { song: side, stem: (s) => STEMS.includes(s), in: (v) => typeof v === 'boolean' },
  stemsReady: { song: side },
  blend: { x: (n) => number(n) && n >= 0 && n <= 1 },
  level: { song: side, db: (n) => number(n) && n >= -60 && n <= 6 },
  loop: {
    song: side,
    on: (v) => typeof v === 'boolean',
    fromBeat: number,
    beats: (n) => number(n) && n > 0,
  },
  start: { song: side, songBeat: number },
  tone: { song: side, band: (b) => BANDS.includes(b), db: (n) => number(n) && n >= -60 && n <= 6 },
  filter: { song: side, x: (n) => number(n) && n >= -1 && n <= 1 },
  end: {},
};
const GESTURES = ['begin', 'move', 'end'];
const DRAGGED = ['tempo', 'blend', 'level', 'tone', 'filter'];

export function newSet({ sampleRate, blockFrames = 128, stretcher, made }) {
  return {
    format: SET_FORMAT,
    version: SET_VERSION,
    sampleRate,
    blockFrames,
    stemGlideMs: 30,
    blendCurve: 'smooth',
    moveGlideMs: 20,
    stretcher,
    made,
    songs: [],
    events: [],
  };
}

/** Adds a song and returns its place in `songs`. A song already there (same hash) is reused. */
export function addSong(set, song) {
  const found = set.songs.findIndex((item) => item.hash === song.hash);
  if (found >= 0) return found;
  set.songs.push(song);
  return set.songs.length - 1;
}

/**
 * Adds one event. `at` is the engine frame, `beat` the same moment in project beats.
 * A dragged move closer than MOVE_SPACING_FRAMES to the last kept one of the same drag
 * replaces nothing and is dropped; begin and end are always kept. Returns the event, or
 * null when it was dropped.
 */
export function addEvent(set, at, beat, type, fields = {}) {
  const last = set.events[set.events.length - 1];
  if (last && at < last.at) throw new Error(`event at ${at} is before the last one at ${last.at}`);
  if (last && last.type === 'end') throw new Error('the set has ended');
  if (fields.g === 'move') {
    for (let i = set.events.length - 1; i >= 0; i--) {
      const earlier = set.events[i];
      if (earlier.type !== type || earlier.song !== fields.song || earlier.band !== fields.band)
        continue;
      if (earlier.g && at - earlier.at < MOVE_SPACING_FRAMES) return null;
      break;
    }
  }
  const event = { at, seq: set.events.length, beat, type, ...fields };
  if (!FIELDS[type]) throw new Error(`this build does not write "${type}" events`);
  const problem = eventProblem(event, set);
  if (problem) throw new Error(problem);
  set.events.push(event);
  return event;
}

function eventProblem(event, set) {
  if (typeof event.type !== 'string') return `event ${event.seq}: no type`;
  if (!whole(event.at)) return `event ${event.seq}: "at" must be a whole frame`;
  if (!number(event.beat)) return `event ${event.seq}: "beat" must be a number`;
  // A type this build does not know is kept and skipped (see skippedTypes), so that a set
  // from a later build of the same version still opens.
  const fields = FIELDS[event.type];
  if (!fields) return null;
  for (const [name, ok] of Object.entries(fields))
    if (!ok(event[name])) return `event ${event.seq} (${event.type}): bad "${name}"`;
  if (event.g !== undefined && !(DRAGGED.includes(event.type) && GESTURES.includes(event.g)))
    return `event ${event.seq} (${event.type}): bad "g"`;
  if (event.type === 'load' && event.ref >= set.songs.length)
    return `event ${event.seq}: no song ${event.ref}`;
  return null;
}

/** Every reason this is not a set this build can play. An empty list means it can. */
export function setProblems(set) {
  const problems = [];
  if (!set || set.format !== SET_FORMAT) return ['not a set'];
  if (set.version !== SET_VERSION) return [`version ${set.version} is not known to this build`];
  if (!(set.sampleRate > 0)) problems.push('no sample rate');
  if (set.blendCurve !== 'smooth') problems.push(`blend curve "${set.blendCurve}" is not known`);
  if (!Array.isArray(set.songs) || !Array.isArray(set.events))
    return [...problems, 'no songs or events'];
  set.songs.forEach((song, i) => {
    if (typeof song.hash !== 'string' || !song.hash.startsWith('sha256:'))
      problems.push(`song ${i}: no content hash`);
    if (!Array.isArray(song.map) || song.map.length < 2) problems.push(`song ${i}: no beat map`);
    else
      for (let p = 1; p < song.map.length; p++)
        if (!(song.map[p][0] > song.map[p - 1][0] && song.map[p][1] > song.map[p - 1][1])) {
          problems.push(`song ${i}: the beat map goes backwards at point ${p}`);
          break;
        }
  });
  const loaded = Array(SIDES).fill(false);
  const ready = Array(SIDES).fill(false);
  let at = 0;
  set.events.forEach((event, i) => {
    if (event.seq !== i) problems.push(`event ${i}: seq is ${event.seq}`);
    if (event.at < at) problems.push(`event ${i}: goes back in time`);
    at = event.at;
    const problem = eventProblem(event, set);
    if (problem) return problems.push(problem);
    if (!FIELDS[event.type]) return undefined;
    if (event.type === 'load') {
      loaded[event.song] = true;
      ready[event.song] = set.songs[event.ref].stems?.from === 'given';
    } else if (event.type === 'clear') loaded[event.song] = false;
    else if ('song' in event && !loaded[event.song])
      problems.push(`event ${i} (${event.type}): side ${event.song} holds no song`);
    if (event.type === 'stemsReady') ready[event.song] = true;
    if (event.type === 'stem' && !ready[event.song])
      problems.push(`event ${i}: a stem move before the stems were ready`);
    if (event.type === 'end' && i !== set.events.length - 1)
      problems.push(`event ${i}: "end" is not the last event`);
  });
  if (set.events.length && set.events[set.events.length - 1].type !== 'end')
    problems.push('the set has no end');
  return problems;
}

/**
 * The event types in this set that this build does not know, each with how many there are.
 * Such events are kept in the file and skipped in play. When this is not empty the reader
 * must say that the set may not sound as it did.
 */
export function skippedTypes(set) {
  const counts = {};
  for (const event of set.events ?? [])
    if (!FIELDS[event.type]) counts[event.type] = (counts[event.type] ?? 0) + 1;
  return counts;
}

/** Seconds into the file for a song beat, by the song's frozen beat map. */
export function songSeconds(song, songBeat) {
  const { map, bpm } = song;
  const beatSeconds = 60 / bpm;
  if (songBeat <= map[0][0]) return map[0][1] + (songBeat - map[0][0]) * beatSeconds;
  const end = map[map.length - 1];
  if (songBeat >= end[0]) return end[1] + (songBeat - end[0]) * beatSeconds;
  let low = 0;
  let high = map.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (map[mid][0] <= songBeat) low = mid;
    else high = mid;
  }
  const [b0, s0] = map[low];
  const [b1, s1] = map[high];
  return s0 + ((songBeat - b0) / (b1 - b0)) * (s1 - s0);
}

/**
 * Gains of the songs for a blend value, by the set's curve. Blend moves between songs 1 and
 * 2. Song 3 keeps the gain those two have in the middle, and moves by its own level.
 */
export function blendGains(x) {
  return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2), Math.SQRT1_2];
}
