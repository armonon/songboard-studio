// The recorded tracks of a project (schema version 2, `doc.record`), and what can be done to
// them. Pure: each gives the next record section, or the same one when nothing changes.
//
//   record: { beat,          whether the Make beat is part of this song
//             tracks: [{ id, name, kind: 'voice'|'guitar'|'music', mute, solo, stem (music),
//                        takes: [{ n, name, audio, from, to, skip, shift, peaks }],
//                        edges: [bar], pick: [take n | null] }] }
//
// A music track is a file brought in (shell/audioFiles.js): one take that also keeps its
// `seconds`, because its length in bars follows the tempo.
// Bars count from 1; `to` is the bar after the last one the take reaches (it may be a
// fraction). `audio` names a recording in takeStore.js; `skip` is the seconds into that
// recording where this take starts (loop passes share one); `shift` is the timing check's
// correction in seconds. `edges` cut the recorded stretch into parts; `pick` is the take
// each part plays.

export const emptyRecord = (beat = false) => ({ beat, tracks: [] });

export const newTrack = (id, kind, name) => ({
  id,
  name,
  kind,
  mute: false,
  solo: false,
  takes: [],
  edges: [],
  pick: [],
});

export const lastBar = (take) => Math.max(Math.floor(take.from) + 1, Math.ceil(take.to - 0.05));
export const nextNumber = (track) => Math.max(0, ...track.takes.map((t) => t.n)) + 1;

/** Does the take cover part `i`? */
export const covers = (track, take, i) =>
  track.edges[i] >= Math.floor(take.from) && track.edges[i] < lastBar(take);

/** New edges over the old ones, keeping each part's pick. */
function recut(track, edges) {
  const pick = edges.slice(0, -1).map((bar) => {
    const old = track.edges.findIndex((edge, i) => bar >= edge && bar < track.edges[i + 1]);
    return old < 0 ? null : track.pick[old];
  });
  return { ...track, edges, pick };
}

/** The take is added and picked for every part it covers. */
export function addTake(track, take) {
  const a = Math.floor(take.from);
  const b = lastBar(take);
  const set = new Set(track.edges);
  set.add(a);
  set.add(b);
  const low = track.edges.length ? track.edges[0] : a;
  const high = track.edges.length ? track.edges.at(-1) : a;
  for (let bar = a + 2; bar < b; bar += 2) if (bar < low || bar > high) set.add(bar);
  const next = recut(
    track,
    [...set].sort((x, y) => x - y)
  );
  const numbered = { ...take, n: take.n ?? nextNumber(track) };
  const takes = [...track.takes, numbered];
  return {
    ...next,
    takes,
    pick: next.pick.map((n, i) => (next.edges[i] >= a && next.edges[i] < b ? numbered.n : n)),
  };
}

export function pickPart(track, i, n) {
  const take = track.takes.find((t) => t.n === n);
  if (!take || !covers(track, take, i) || track.pick[i] === n) return track;
  return { ...track, pick: track.pick.map((old, at) => (at === i ? n : old)) };
}

/** Moves the edge between parts k-1 and k, never onto a neighbour. */
export function moveEdge(track, k, bar) {
  if (k < 1 || k >= track.edges.length - 1) return track;
  const to = Math.max(track.edges[k - 1] + 1, Math.min(track.edges[k + 1] - 1, Math.round(bar)));
  if (to === track.edges[k]) return track;
  return { ...track, edges: track.edges.map((edge, i) => (i === k ? to : edge)) };
}

export function deleteTake(track, n) {
  const takes = track.takes.filter((t) => t.n !== n);
  if (takes.length === track.takes.length) return track;
  if (!takes.length) return { ...track, takes, edges: [], pick: [] };
  const next = { ...track, takes };
  next.pick = track.pick.map((old, i) => {
    if (old !== n) return old;
    return [...takes].reverse().find((t) => covers(next, t, i))?.n ?? null;
  });
  return next;
}

export const startOver = (track) =>
  track.takes.length ? { ...track, takes: [], edges: [], pick: [] } : track;

export function renameTake(track, n, name) {
  const clean = name.trim().slice(0, 40);
  return {
    ...track,
    takes: track.takes.map((t) => (t.n === n ? { ...t, name: clean || undefined } : t)),
  };
}

/** A file brought in keeps its length in seconds when the tempo changes, so its bars change. */
export function retime(record, bpm) {
  if (!record.tracks.some((t) => t.kind === 'music')) return record;
  return {
    ...record,
    tracks: record.tracks.map((track) => {
      const [take] = track.takes;
      if (track.kind !== 'music' || !take?.seconds) return track;
      const to = take.from + (take.seconds * bpm) / 240;
      return {
        ...track,
        takes: [{ ...take, to }],
        edges: [take.from, Math.max(take.from + 1, Math.ceil(to - 0.05))],
      };
    }),
  };
}

/** What plays: runs of parts from one take. [{ take, from, to }] in bars. */
export function segments(track) {
  const out = [];
  track.pick.forEach((n, i) => {
    const take = track.takes.find((t) => t.n === n);
    if (!take) return;
    const from = Math.max(track.edges[i], take.from);
    const to = Math.min(track.edges[i + 1], take.to);
    if (to <= from) return;
    const last = out.at(-1);
    if (last && last.take === take && Math.abs(last.to - from) < 1e-9) last.to = to;
    else out.push({ take, from, to });
  });
  return out;
}

/** The record section with one track changed; a track not there yet is added. */
export function withTrack(record, track, change) {
  const found = record.tracks.find((t) => t.id === track.id);
  const next = change(found || track);
  if (found && next === found) return record;
  return {
    ...record,
    tracks: found
      ? record.tracks.map((t) => (t.id === track.id ? next : t))
      : [...record.tracks, next],
  };
}

/** Is this recording already part of the record section? */
export const usesAudio = (record, audio) =>
  record.tracks.some((t) => t.takes.some((take) => take.audio === audio));

/**
 * The takes one capture gives: one, or one per time round a loop. `lead` is the seconds
 * recorded before the loop's first bar.
 */
export function cutPasses({ audio, from, seconds, barSeconds, shift, loop, lead = 0, peaks }) {
  const part = (skip, start, length) => {
    const total = peaks.length / Math.max(seconds, 1e-9);
    return {
      audio,
      from: start,
      to: start + length / barSeconds,
      skip,
      shift,
      peaks: peaks.slice(Math.floor(skip * total), Math.ceil((skip + length) * total)),
    };
  };
  if (!loop) return seconds > 0.2 ? [part(0, from, seconds)] : [];
  const length = (loop[1] - loop[0]) * barSeconds;
  const out = [];
  for (let at = lead; at < seconds - 0.2; at += length)
    // A last pass that stopped within its first half bar is the singer reaching for stop.
    if (!out.length || seconds - at > barSeconds / 2)
      out.push(part(at, loop[0], Math.min(length, seconds - at)));
  return out;
}
