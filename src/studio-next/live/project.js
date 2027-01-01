// A set becomes a normal shell document. Source takes, not a stereo bounce,
// travel in the project archive. The event list is kept separate from edits.
import { musicTrack, storeAudio } from '../shell/audioFiles.js';
import { fromShell, toShell } from '../timeline/shellProject.js';
import { block } from '../timeline/model.js';
import { read, save } from './store.js';
import { readKey } from './match.js';
import { setProblems } from './setFormat.js';
import { rate, stretch } from './sources.js';
import { paint } from './arrange.js';

const roles = ['Vocals', 'Drums', 'Bass', 'Other'];
const codes = ['vox', 'drm', 'bas', 'oth'];

export async function makeSetDocument(
  doc,
  project,
  { source = (hash) => read(hash, 'sources'), store = storeAudio } = {}
) {
  const { set, blocks, tempo } = project;
  const problems = setProblems(set);
  if (problems.length) throw Error(problems.join(', '));
  const initial = set.events.find((e) => e.type === 'tempo')?.bpm || tempo;
  const key = readKey(set.songs[0]?.key);
  const tracks = [],
    lanes = new Map(),
    loaded = new Set();
  for (const event of set.events) {
    if (event.type !== 'load') continue;
    const { ref, song: side } = event;
    const tag = side + '-' + ref;
    if (loaded.has(tag)) continue;
    loaded.add(tag);
    const meta = set.songs[ref],
      parts = await source(meta.hash);
    if (!parts?.length) throw Error('Missing audio for ' + meta.name);
    for (let j = 0; j < parts.length; j++) {
      const channels = parts[j];
      if (!channels?.length) continue;
      const id = 'live-' + tag + '-' + j;
      const name = side + 1 + ' · ' + (parts.length === 1 ? 'Song' : roles[j]) + ' · ' + meta.name;
      const data = channels[0],
        seconds = data.length / rate;
      const audio = await store(channels, { project: doc.id });
      const track = musicTrack(
        {
          id,
          name,
          stem: parts.length === 1 ? 'oth' : codes[j],
          audio,
          seconds,
          data,
          sides: channels.length > 1 ? channels : null,
        },
        tempo
      );
      track.live = { ref, side, index: side * 4 + j, bpm: meta.bpm, initial };
      tracks.push(track);
      lanes.set(
        'record:' + id,
        blocks
          .filter((b) => b.ref === ref && b.index === side * 4 + j)
          .map((b) =>
            block({
              sourceId: 'record:' + id + ':take1',
              start: (b.at * initial) / (60 * rate),
              length: ((b.end - b.at) * initial) / (60 * rate),
              offset: ((b.pos / rate) * initial) / tempo,
              gain: b.db,
              live: {
                initial,
                bpm: b.bpm,
                pitch: b.pitch,
                pos: b.pos,
                loop: b.loop,
                treatment: b.treatment,
                points: b.points,
                offsetTempo: tempo,
              },
            })
          )
      );
    }
  }
  if (!tracks.length) throw Error('This set has no audio.');
  const made = {
    ...doc,
    tempoMap: [{ beat: 0, bpm: tempo }],
    record: { beat: false, tracks },
    liveSet: set,
    ...(key ? { key: { tonic: key.pitch, mode: key.minor ? 'minor' : 'major' } } : {}),
  };
  const { project: before } = fromShell(made);
  return toShell(made, before, {
    ...before,
    tracks: before.tracks.map((t) => ({ ...t, blocks: lanes.get(t.id) })),
  });
}
export async function openSet(session, project) {
  if (project.documentId) {
    if (session.state.history?.now.id === project.documentId) return;
    if (await session.open(project.documentId)) return;
    if (session.state.problem) throw Error('This project cannot be opened here.');
  }
  await session.create({
    name:
      'Set · ' +
      project.set.songs
        .map((s) => s.name)
        .join(' + ')
        .slice(0, 60),
    beat: false,
    make: (doc) => makeSetDocument(doc, project),
  });
  await save({ ...project, documentId: session.state.history.now.id });
}

// Rebuild the parts that require independent tempo and key changes off the
// audio thread. One transformed version per take and setting, reused across cuts.
export async function liveSources(
  record,
  arranged,
  buffers,
  bpm,
  cache = new Map(),
  transform = stretch,
  cancelled = () => false
) {
  const result = {};
  const frames = Math.round((arranged.beats * 60 * rate) / bpm);
  const frame = (beat) => Math.round((beat * 60 * rate) / bpm);
  for (const track of record.tracks) {
    if (!track.live) continue;
    const take = track.takes[0],
      raw = buffers.get(take.audio);
    if (!raw) throw Error('Missing stem: ' + track.name);
    const source = Array.isArray(raw) ? raw : [raw];
    const scale = track.live.initial / bpm;
    const l = new Float32Array(frames),
      r = new Float32Array(frames);
    for (const clip of arranged.takes[track.id] || []) {
      if (cancelled()) return null;
      const { live } = clip;
      const target = live.bpm / scale;
      const key = [
        take.audio,
        track.live.bpm,
        target,
        live.pitch,
        JSON.stringify(live.treatment),
      ].join('/');
      let data = cache.get(key);
      if (!data) {
        data = await transform(source, track.live.bpm, target, live.pitch, live.treatment);
        if (cancelled()) return null;
        if (cache.size >= 12) cache.delete(cache.keys().next().value);
        cache.set(key, data);
      }
      const pass = clip.repeat || clip.length;
      const start = frame(clip.start),
        end = frame(clip.start + clip.length);
      const fadeIn = frame(clip.fadeIn),
        fadeOut = frame(clip.fadeOut);
      for (
        let done = 0, phase = clip.phase || 0;
        done < clip.length - 1e-9;
        done += pass - phase, phase = 0
      ) {
        const at = frame(clip.start + done);
        const n = Math.min(end, frame(clip.start + done + pass - phase)) - at;
        if (n <= 0) continue;
        const pos = Math.round((clip.offset * rate + frame(phase)) / scale);
        const points = live.points.map((p) => ({ ...p, at: p.at + live.pos - pos }));
        const left = new Float32Array(n),
          right = new Float32Array(n);
        paint(
          { at: 0, end: n / scale, pos, loop: live.loop, points, db: clip.gain },
          data,
          left,
          right,
          scale
        );
        for (let i = 0; i < n; i++) {
          const level = Math.min(
            1,
            fadeIn ? (at + i - start) / fadeIn : 1,
            fadeOut ? (end - at - i) / fadeOut : 1
          );
          l[at + i] += left[i] * level;
          r[at + i] += right[i] * level;
        }
      }
    }
    result[track.id] = { l, r, loop: frames };
  }
  return result;
}
