// A project as small documents and audio chunks, each named by its content, and a manifest
// that names them all:
//
//   { v: 1, id, name, updatedAt,
//     parts: { meta, mix, arrangement, make, record, makeTracks: [], recordTracks: [] },
//     audio: { <audio id>: { rate, frames, channels: [[chunk hash, ...], ...] } },
//     content }       one hash of parts and audio: equal means the same project
//
// A change to one track uploads that track's document and nothing else. Audio is 32-bit float,
// little endian, in chunks of CHUNK bytes. A chunk's name is that of those bytes; what is sent
// and stored under it may be packed smaller (pack.js), and is checked after unpacking.
import { pack, unpack } from '../shell/store.js';
import { bytesText, sha256, stableJson, textBytes } from './hash.js';
import { unpackAudio } from './pack.js';

export const CHUNK = 1 << 20;
const bytesOf = (f) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength);

async function audioEntry(rate, sides, blobs) {
  const channels = [];
  for (const side of sides) {
    const bytes = bytesOf(side);
    const names = [];
    for (let at = 0; at < bytes.length; at += CHUNK) {
      const piece = bytes.subarray(at, at + CHUNK);
      const name = await sha256(piece);
      blobs.set(name, piece);
      names.push(name);
    }
    channels.push(names);
  }
  return { rate, frames: sides[0].length, channels };
}

/** The name a chopped beat's audio goes by: its content's. */
async function chopId(sides) {
  const names = [];
  for (const side of sides) names.push(await sha256(bytesOf(side)));
  return `chop-${(await sha256(textBytes(names))).slice(0, 32)}`;
}

/**
 * `project`: { doc, takes: Map(id -> { rate, sides } or null) } as local.read gives it.
 * `known`: the manifest already in the cloud, whose entry stands in for a recording that is
 * not on this device. Returns { manifest, blobs: Map(hash -> bytes), missing: [ids] }.
 */
export async function describe({ doc, takes }, known = null) {
  const blobs = new Map();
  const add = async (value) => {
    const bytes = textBytes(value);
    const name = await sha256(bytes);
    blobs.set(name, bytes);
    return name;
  };
  const ids = new WeakMap();
  for (const track of doc.make.tracks)
    if (track.sample) ids.set(track.sample.channels, await chopId(track.sample.channels));
  const { stored, assets } = pack(doc, ids, () => '');
  const audio = {};
  for (const { id, channels } of assets)
    audio[id] = await audioEntry(
      doc.make.tracks.find((t) => ids.get(t.sample?.channels) === id).sample.rate,
      channels,
      blobs
    );
  const missing = [];
  for (const [id, take] of takes) {
    if (take) audio[id] = await audioEntry(take.rate, take.sides, blobs);
    else {
      missing.push(id);
      if (known?.audio[id]) audio[id] = known.audio[id];
    }
  }
  const { id, name, updatedAt, make, record, mix, arrangement, ...meta } = stored;
  const { tracks: makeTracks, ...makeRest } = make;
  const { tracks: recordTracks, ...recordRest } = record ?? {};
  const parts = {
    meta: await add({ id, name, ...meta }),
    mix: await add(mix ?? null),
    arrangement: await add(arrangement ?? null),
    make: await add(makeRest),
    record: await add(record ? recordRest : null),
    makeTracks: await Promise.all(makeTracks.map(add)),
    recordTracks: await Promise.all((recordTracks ?? []).map(add)),
  };
  const content = await sha256(textBytes({ parts, audio }));
  return {
    manifest: { v: 1, id, name, updatedAt, parts, audio, content },
    blobs,
    missing,
  };
}

/** Every blob a manifest names. */
export const namedBy = ({ parts, audio }) => [
  ...Object.values(parts).flat(),
  ...Object.values(audio).flatMap((a) => a.channels.flat()),
];

/** The bytes behind a name, unpacked and checked: what arrives damaged is refused. */
export async function fetched(get, name) {
  const bytes = unpackAudio(await get(name));
  if ((await sha256(bytes)) !== name) throw new Error('A download arrived damaged.');
  return bytes;
}

/** The project a manifest names: { doc, takes }. */
export async function rebuild(manifest, get) {
  const part = async (name) => bytesText(await fetched(get, name));
  const { parts } = manifest;
  const [meta, mix, arrangement, make, record] = await Promise.all(
    [parts.meta, parts.mix, parts.arrangement, parts.make, parts.record].map(part)
  );
  const makeTracks = [];
  for (const name of parts.makeTracks) makeTracks.push(await part(name));
  const recordTracks = [];
  for (const name of parts.recordTracks) recordTracks.push(await part(name));
  const stored = {
    ...meta,
    updatedAt: manifest.updatedAt,
    make: { ...make, tracks: makeTracks },
    ...(record && { record: { ...record, tracks: recordTracks } }),
    ...(mix !== null && { mix }),
    arrangement,
  };
  const sides = async ({ frames, channels }) => {
    const out = [];
    for (const names of channels) {
      const data = new Float32Array(frames);
      const bytes = bytesOf(data);
      let at = 0;
      for (const name of names) {
        const piece = await fetched(get, name);
        bytes.set(piece, at);
        at += piece.length;
      }
      if (at !== bytes.length) throw new Error('A download arrived damaged.');
      out.push(data);
    }
    return out;
  };
  const chops = new Map();
  const takes = new Map();
  const chopIds = new Set(makeTracks.map((t) => t.sample?.asset).filter(Boolean));
  for (const [id, entry] of Object.entries(manifest.audio)) {
    if (chopIds.has(id)) chops.set(id, await sides(entry));
    else takes.set(id, { rate: entry.rate, sides: await sides(entry) });
  }
  const { doc, lost } = unpack(stored, chops, new WeakMap());
  if (lost.length) throw new Error('Audio is missing from the saved project.');
  return { doc, takes };
}

export const same = (a, b) => stableJson(a) === stableJson(b);
