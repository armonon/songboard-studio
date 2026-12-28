// The project as it is kept: format "songboard-project", version 2. This is the thin layer the
// screens share. It can sit on A1's model in beats: `tempoMap` and `signature` have its shape,
// and `arrangement` is where its version-2 arrangement (audio tracks and clips) goes. Nothing
// here reads or checks `arrangement`; it is carried as it is.
//
//   { format, version, id, name, createdAt, updatedAt,
//     tempoMap: [{ beat: 0, bpm }], signature: { numerator, denominator },
//     key: { tonic: 0..11, mode: 'major' | 'minor' },
//     make: { swing, snap, click, loop, countIn, countAlways, scaleLock, chords, tracks },
//     record: { beat, tracks },      the recorded tracks (record/takes.js); from version 2
//     arrangement: null }
//
// make.tracks are Make's beat and note tracks (make/project.js). A chopped beat carries its
// audio as sample: { name, rate, channels } in memory, and as sample: { name, rate, asset }
// on disk (store.js).
import { newProject } from '../make/project.js';
import { emptyRecord } from '../record/takes.js';

export const FORMAT = 'songboard-project';
export const VERSION = 3;

export function newDocument({ id, name, now = Date.now(), beat = false }) {
  const { name: _name, tempo, key, mode, ...make } = newProject();
  return {
    format: FORMAT,
    version: VERSION,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    tempoMap: [{ beat: 0, bpm: tempo }],
    signature: { numerator: 4, denominator: 4 },
    key: { tonic: key, mode },
    make,
    record: emptyRecord(beat),
    arrangement: null,
  };
}

/** What Make works on: its own flat shape. */
export const toMake = (doc) => ({
  ...doc.make,
  name: doc.name,
  tempo: doc.tempoMap[0].bpm,
  key: doc.key.tonic,
  mode: doc.key.mode,
});

export function fromMake(doc, made) {
  const { name, tempo, key, mode, ...make } = made;
  const [first, ...later] = doc.tempoMap;
  return {
    ...doc,
    name,
    tempoMap: tempo === first.bpm ? doc.tempoMap : [{ ...first, bpm: tempo }, ...later],
    key: { tonic: key, mode },
    make,
  };
}

/**
 * An older version brought to this one. Version 1 was only ever Make's, so its beat counts.
 * Version 3 lets a take hold two channels (`channels: 2`): an older take has one, as before.
 */
export function migrate(doc) {
  if (doc?.format !== FORMAT || !(doc.version < VERSION)) return doc;
  const two = doc.version === 1 ? { ...doc, record: emptyRecord(true) } : doc;
  return { ...two, version: VERSION };
}

/** 'ok', 'newer' (saved by a later version: open nothing, change nothing) or 'bad'. */
export function readable(doc) {
  if (doc?.format !== FORMAT || !Number.isInteger(doc.version)) return 'bad';
  if (doc.version > VERSION) return 'newer';
  const fine =
    Number.isFinite(doc.tempoMap?.[0]?.bpm) &&
    Number.isInteger(doc.key?.tonic) &&
    Array.isArray(doc.make?.tracks) &&
    doc.make.tracks.length > 0;
  return fine ? 'ok' : 'bad';
}
