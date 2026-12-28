// "Save a copy as a file": one project with its audio, as a ZIP that can be opened again here
// or on another device. And what "Free up space" and "Find missing files" work from.
//
//   project.json        { format: 'songboard-archive', version: 1, doc, recordings: [...] }
//   chop/<n>.f32        the audio of chopped beats (32-bit float, little endian)
//   takes/<id>.f32      the recordings the project's takes use
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createTakeStore } from '../record/takeStore.js';
import { storeAudio } from './audioFiles.js';
import { migrate, readable } from './document.js';
import { pack, unpack } from './store.js';

const FORMAT = 'songboard-archive';
const ID = /^[A-Za-z0-9-]{1,80}$/;
const bytesOf = (f) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
const floatsOf = (b) => new Float32Array(b.slice().buffer, 0, Math.floor(b.length / 4));

/** The ids of the recordings a project's takes use. */
export const takeAudioIds = (doc) => [
  ...new Set((doc.record?.tracks ?? []).flatMap((t) => t.takes.map((k) => k.audio))),
];

export const archiveName = (doc) =>
  `${doc.name.replace(/[^\p{L}\p{N} ()_-]+/gu, '').trim() || 'Project'}.songboard.zip`;

/** The file's bytes. A take whose audio is not here is left out and counted in `missing`. */
export async function packArchive(doc, { store = createTakeStore() } = {}) {
  const files = {};
  const chop = new Map(); // channels -> index
  const { stored, assets } = pack(doc, chop, () => chop.size);
  for (const { id, channels } of assets)
    channels.forEach((data, c) => (files[`chop/${id}-${c}.f32`] = bytesOf(data)));
  const recordings = [];
  let missing = 0;
  for (const id of takeAudioIds(doc)) {
    const [record, sides] = await Promise.all([store.get(id), store.channels(id)]);
    if (!record || !sides) {
      missing += 1;
      continue;
    }
    recordings.push({ id, rate: record.rate, channels: sides.length });
    files[`takes/${id}.f32`] = bytesOf(sides[0]);
    if (sides[1]) files[`takes/${id}.right.f32`] = bytesOf(sides[1]);
  }
  const chops = assets.map(({ id, channels }) => ({ id, channels: channels.length }));
  files['project.json'] = strToU8(
    JSON.stringify({ format: FORMAT, version: 1, doc: stored, chops, recordings })
  );
  // Stored, not squeezed: float audio hardly shrinks, and a long song would take seconds.
  return { bytes: zipSync(files, { level: 0 }), missing };
}

/**
 * The project in a saved file, its recordings put on this device: a document for
 * session.copy(), or null when the file is not one of ours or is from a newer version.
 */
export async function openArchive(bytes, { store = createTakeStore() } = {}) {
  let files;
  let about;
  try {
    files = unzipSync(bytes);
    about = JSON.parse(strFromU8(files['project.json']));
  } catch {
    return null;
  }
  if (about?.format !== FORMAT || about.version !== 1) return null;
  const stored = migrate(about.doc);
  if (readable(stored) !== 'ok') return null;
  const assets = new Map(
    (about.chops ?? []).flatMap(({ id, channels }) => {
      const read = Array.from({ length: channels }, (_, c) => files[`chop/${id}-${c}.f32`]);
      return read.every(Boolean) ? [[id, read.map(floatsOf)]] : [];
    })
  );
  const { doc, lost } = unpack(stored, assets, new WeakMap());
  if (lost.length) return null;
  for (const { id, rate, channels } of about.recordings ?? []) {
    const names = [`takes/${id}.f32`, ...(channels === 2 ? [`takes/${id}.right.f32`] : [])];
    const sides = names.map((n) => files[n]);
    if (!ID.test(id) || !sides.every(Boolean) || !(rate > 0)) continue;
    if (await store.samples(id)) continue;
    await storeAudio(sides.map(floatsOf), { project: doc.id, id, rate, store });
  }
  return doc;
}

/**
 * Recordings no project state uses, and how big they are. `references`: the store's text of
 * everything kept. One that is still being recorded, or waits to become a take, is left alone.
 */
export async function unused(references, { store = createTakeStore() } = {}) {
  const ids = [];
  let bytes = 0;
  for (const record of await store.all()) {
    if (!record.done || references.includes(record.id)) continue;
    ids.push(record.id);
    for (const side of (await store.channels(record.id)) ?? []) bytes += side.length * 4;
  }
  return { ids, bytes };
}

export async function deleteRecordings(ids, { store = createTakeStore() } = {}) {
  for (const id of ids) await store.remove(id);
}

/** The takes of this project whose audio is not on this device. */
export async function missingAudio(doc, { store = createTakeStore() } = {}) {
  const out = [];
  for (const id of takeAudioIds(doc)) {
    if (await store.samples(id)) continue;
    const track = doc.record.tracks.find((t) => t.takes.some((k) => k.audio === id));
    const take = track.takes.find((k) => k.audio === id);
    out.push({ id, track: track.name, take: take.n });
  }
  return out;
}

export function download(bytes, name, type = 'application/zip') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
