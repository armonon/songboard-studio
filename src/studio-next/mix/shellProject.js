// The shell's project (shell/document.js) as Mix sees it. The recorded tracks and Make's
// tracks are the strips. Mute and solo of a recorded track are the Record screen's own. What
// Mix adds is kept in the document under `mix`, which the shell carries and saves untouched:
//
//   mix: { master: { level }, title?, artist?,
//          tracks: { [trackId]: { level, pan, mute, solo, leaveAlone, chain } } }
//
// A project Mix has never changed has no `mix`: every strip is flat, so it sounds as in Make.
import { keyNameOf } from '../shell/keyMenu.jsx';
import { toMake } from '../shell/document.js';
import { heardTracks } from './songSources.js';
import { SOUND_WORDS, W } from '../shell/words.js';

const FLAT = { level: 0, pan: 0, mute: false, solo: false, leaveAlone: false, chain: [] };

function strip(track, settings) {
  const own = { ...FLAT, ...settings };
  if (track.kind === 'beat') {
    return { id: track.id, name: W.beat, kind: W.beat, stem: 'drm', ...own };
  }
  const bass = track.id === 'bass';
  return {
    id: track.id,
    name: SOUND_WORDS[track.sound],
    kind: bass ? W.bassTrack : W.keys,
    stem: bass ? 'bas' : 'key',
    ...own,
  };
}

function takeStrip(track, settings) {
  const guitar = track.kind === 'guitar';
  const music = track.kind === 'music'; // a file brought in, with the stem it was given
  return {
    id: track.id,
    name: track.name,
    kind: music ? W.music : guitar ? W.guitar : W.voice,
    stem: music ? track.stem : guitar ? 'gtr' : 'vox',
    ...FLAT,
    ...settings,
    mute: track.mute,
    solo: track.solo,
  };
}

// Mute and solo of a Make track as an earlier Arrange kept them.
function silenced(doc, id) {
  const old = doc.arrangement?.songboard?.tracks?.[id];
  return { mute: Boolean(old?.muted), solo: Boolean(old?.solo) };
}

export function toMix(doc) {
  const made = toMake(doc);
  const mix = doc.mix ?? {};
  return {
    title: mix.title ?? doc.name,
    artist: mix.artist ?? '',
    tempo: made.tempo,
    key: keyNameOf(made.key, made.mode),
    pitchKey: { tonic: made.key, mode: made.mode },
    master: { level: 0, ...mix.master },
    tracks: [
      ...heardTracks(doc.record).map((track) => takeStrip(track, mix.tracks?.[track.id])),
      // A "Sing or play" project has no beat until Make is used (document.js, `record.beat`).
      ...(doc.record?.beat === false ? [] : made.tracks).map((track) =>
        strip(track, { ...silenced(doc, track.id), ...mix.tracks?.[track.id] })
      ),
    ],
  };
}

const KEPT = Object.keys(FLAT);

/** The document with a changed mix in it. Everything of Make's stays the same object. */
export function fromMix(doc, before, after) {
  const mix = {
    ...doc.mix,
    master: after.master,
    tracks: {
      ...doc.mix?.tracks,
      ...Object.fromEntries(
        after.tracks.map((t) => [t.id, Object.fromEntries(KEPT.map((key) => [key, t[key]]))])
      ),
    },
  };
  if (after.title !== before.title) mix.title = after.title;
  if (after.artist !== before.artist) mix.artist = after.artist;
  if (JSON.stringify(after) === JSON.stringify(before)) return doc;
  const next = { ...doc, mix };
  const strips = new Map(after.tracks.map((t) => [t.id, t]));
  const changed = (t) => {
    const s = strips.get(t.id);
    return s && (s.mute !== t.mute || s.solo !== t.solo);
  };
  if (doc.record?.tracks.some(changed)) {
    next.record = {
      ...doc.record,
      tracks: doc.record.tracks.map((t) =>
        changed(t) ? { ...t, mute: strips.get(t.id).mute, solo: strips.get(t.id).solo } : t
      ),
    };
  }
  return next;
}
