// What Export writes: the song, its stems (by colour) or every track, as WAV files; more than
// one file comes as a ZIP. `withProject` adds an Ableton Live set of the tracks.
import { zipSync } from 'fflate';
import { buildAbletonPack, safeName } from '../../utils/abletonExport/abletonPack.js';
import { W } from '../mock/words.js';
import { buildPlan } from '../mix/plan.js';
import { renderPlan } from '../mix/render.js';
import { measure } from '../mix/render.js';
import { finishTo } from './loudness.js';
import { readWav, writeWav } from './wav.js';

export const STEM_GROUPS = [
  { name: W.vocals, stems: ['vox'] },
  { name: W.drums, stems: ['drm'] },
  { name: W.bass, stems: ['bas'] },
  { name: W.other, stems: ['gtr', 'key', 'oth'] },
];

export const TAIL_SECONDS = 4;

/** Where the song stops after it has rung out (-60 dB), looking at `tail` extra frames. */
function ringEnd({ l, r }, from) {
  let end = l.length;
  while (end > from && Math.abs(l[end - 1]) < 0.001 && Math.abs(r[end - 1]) < 0.001) end -= 1;
  return end;
}

export function fadeOut({ l, r }, frames) {
  const n = Math.min(frames, l.length);
  for (let i = 0; i < n; i += 1) {
    const gain = i / n; // 0 at the very end
    l[l.length - 1 - i] *= gain;
    r[r.length - 1 - i] *= gain;
  }
}

/**
 * The song before the Finish stage. `ending`: 'cut' (as it is), 'ring' (let the effects ring
 * out) or 'fade' (the last two bars fade to nothing).
 */
export async function renderSong(
  x,
  rate,
  sources,
  session,
  { ending = 'cut', render, length, ...options } = {}
) {
  const frames = Math.max(0, ...Object.values(sources).map((s) => s.l.length));
  const tail = ending === 'ring' ? TAIL_SECONDS * rate : 0;
  const plan = buildPlan(session, options);
  let mix = render
    ? await render(plan, { frames, tail })
    : renderPlan(x, rate, sources, plan, { frames, tail });
  if (ending === 'ring') {
    const end = length ?? ringEnd(mix, frames);
    mix = { l: mix.l.slice(0, end), r: mix.r.slice(0, end) };
  }
  if (ending === 'fade') fadeOut(mix, Math.round((8 * 60 * rate) / session.tempo));
  return mix;
}

const report = (x, rate, bytes) => {
  const file = readWav(bytes);
  const read = measure(x, rate, file);
  return { lufs: read.lufs, truePeakDb: read.truePeakDb, seconds: file.l.length / rate };
};

/**
 * options: what ('song' | 'stems' | 'tracks'), target (LUFS or null), bits (24 | 32),
 * withEffects, withMaster, withProject, ending, onProgress(0..1).
 * Returns { name, bytes, zip, report } where report is measured on the song file as written.
 */
export async function exportSong(x, rate, sources, session, options) {
  const {
    what = 'song',
    target = -14,
    bits = 24,
    withEffects = true,
    withMaster = false,
    withProject = false,
    ending = 'cut',
    onProgress = () => {},
    // (plan, { frames, tail }) -> { l, r }: the engine's offline render. Without it, the mix core.
    render,
  } = options;
  const title = session.title.trim() || W.project;
  const base = safeName(title);
  const tags = { bits, title, artist: session.artist.trim() };

  const mixed = await renderSong(x, rate, sources, session, { ending, render });
  const song = finishTo(x, rate, mixed, target);
  // Through the engine, the file is what the engine plays with the Finish stage in its chain.
  if (render && song.finish) {
    const through = { ending, render, finish: song.finish, length: mixed.l.length };
    Object.assign(song, await renderSong(x, rate, sources, session, through));
  }
  const songFile = writeWav(song, rate, tags);
  const summary = { ...report(x, rate, songFile), target, reached: song.reached };
  onProgress(0.4);

  const files = {};
  const groups =
    what === 'stems'
      ? STEM_GROUPS.map((g) => ({
          name: g.name,
          ids: session.tracks.filter((t) => g.stems.includes(t.stem)).map((t) => t.id),
        })).filter((g) => g.ids.length)
      : what === 'tracks'
        ? session.tracks.map((t) => ({ name: t.name, ids: [t.id] }))
        : [];
  // With the master: the master level and Finish's gain. Not the limiter, which only means
  // anything on the whole song.
  const masterDb = withMaster ? session.master.level + (song.finish?.gainDb ?? 0) : 0;
  const part = (ids, extra) =>
    renderSong(x, rate, sources, session, {
      ending,
      render,
      only: ids,
      dry: !withEffects,
      ...extra,
    });
  for (const [i, group] of groups.entries()) {
    files[`${safeName(group.name)}.wav`] = writeWav(await part(group.ids, { masterDb }), rate, {
      ...tags,
      title: `${title}: ${group.name}`,
    });
    onProgress(0.4 + (0.5 * (i + 1)) / groups.length);
  }
  if (what === 'song') files[`${base}.wav`] = songFile;

  if (withProject) {
    const stems = [];
    for (const t of session.tracks) {
      const data = writeWav(await part([t.id], { masterDb: 0 }), rate, { bits, title: t.name });
      stems.push({ name: t.name, data, muted: t.mute });
    }
    const pack = buildAbletonPack({ title, bpm: session.tempo, source: W.appName, stems });
    files[pack.fileName] = pack.blob;
  }
  onProgress(1);

  if (Object.keys(files).length === 1 && what === 'song') {
    return { name: `${base}.wav`, bytes: songFile, zip: false, files: null, report: summary };
  }
  return { name: `${base}.zip`, bytes: null, zip: true, files, report: summary };
}

/** Packs what exportSong returned into one ZIP (the Ableton pack is a Blob, so this waits). */
export async function zipFiles(files) {
  const ready = {};
  for (const [name, data] of Object.entries(files)) {
    ready[name] = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  }
  return zipSync(ready, { level: 0 });
}

/** The things worth a look before exporting. */
export function checkSong(mix, rate, session, sources) {
  const early = Math.round(0.1 * rate);
  const loud = (from, to, limit) => {
    for (let i = from; i < to; i += 1) {
      if (Math.abs(mix.l[i]) > limit || Math.abs(mix.r[i]) > limit) return true;
    }
    return false;
  };
  const last = Math.max(0, mix.l.length - Math.round(0.05 * rate));
  let sum = 0;
  for (let i = last; i < mix.l.length; i += 1) sum += mix.l[i] ** 2 + mix.r[i] ** 2;
  const endRms = Math.sqrt(sum / Math.max(1, 2 * (mix.l.length - last)));
  return {
    start: loud(0, Math.min(early, mix.l.length), 0.001),
    loud: !loud(0, mix.l.length, 1),
    files: session.tracks.every((t) => sources[t.id]),
    end: endRms < 0.003,
  };
}
