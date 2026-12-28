// Beats and time for a tempo map, with the same formulas as the engine (sat_engine.cpp,
// TempoMap): tempo is constant between points, and every conversion is closed-form, so
// nothing drifts. A map is [{ beat, bpm }, ...] with the first point at beat 0.

export const MAX_TEMPO_POINTS = 64;
const clampBpm = (bpm) => Math.min(400, Math.max(20, bpm));

/** A valid map from anything map-shaped; one point at 120 when nothing usable is there. */
export function normalizeTempoMap(points) {
  const out = [];
  for (const point of points || []) {
    if (!Number.isFinite(point?.beat) || !Number.isFinite(point?.bpm)) continue;
    if (out.length && point.beat <= out[out.length - 1].beat) continue;
    out.push({ beat: out.length ? point.beat : 0, bpm: clampBpm(point.bpm) });
    if (out.length === MAX_TEMPO_POINTS) break;
  }
  return out.length ? out : [{ beat: 0, bpm: 120 }];
}

function walk(map) {
  const seconds = [0];
  for (let i = 1; i < map.length; i += 1)
    seconds.push(seconds[i - 1] + ((map[i].beat - map[i - 1].beat) * 60) / map[i - 1].bpm);
  return seconds;
}

export function beatToSeconds(map, beat) {
  const seconds = walk(map);
  let i = 0;
  while (i + 1 < map.length && map[i + 1].beat <= beat) i += 1;
  return seconds[i] + ((beat - map[i].beat) * 60) / map[i].bpm;
}

export function secondsToBeat(map, time) {
  const seconds = walk(map);
  let i = 0;
  while (i + 1 < map.length && seconds[i + 1] <= time) i += 1;
  return map[i].beat + ((time - seconds[i]) * map[i].bpm) / 60;
}
