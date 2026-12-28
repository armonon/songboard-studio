// The project model in beats (version 2) and the two conversions with the model the studio
// saves today (version 1: seconds, one tempo).
//
// What moves to beats: where a clip starts, track automation, markers, the loop.
// What stays in seconds: what belongs to the audio itself and must not move when the tempo
// does: the offset and length of a clip, its fades and its clip automation, note times.
// Nothing is stretched, so every clip carries followsTempo: false.
//
// Converting an old project there and back gives the same numbers (rounded to 1e-10 s), and
// because an old project has one tempo, every clip lands on the same time as before.
import { beatToSeconds, normalizeTempoMap, secondsToBeat } from './tempoMap.js';

export const BEATS_VERSION = 2;

const clean = (seconds) => Math.round(seconds * 1e10) / 1e10;

/** The one tempo of an old project, as the old engine reads it. */
export function legacyTempo(project, settings) {
  const bpm = Number(settings?.bpm || project?.masterBpm || project?.master?.bpm);
  return bpm > 0 && Number.isFinite(bpm) ? bpm : 120;
}

/** Version 1 (seconds) to version 2 (beats). A version 2 project is returned as it is. */
export function migrateToBeats(arranger, { bpm = 120, loop = null, signature } = {}) {
  if (arranger?.version === BEATS_VERSION) return arranger;
  if (arranger?.version !== 1) throw new Error('Project contains invalid arrangement data.');
  const tempoMap = normalizeTempoMap([{ beat: 0, bpm }]);
  const beat = (seconds) => secondsToBeat(tempoMap, seconds);
  const { locators, ...rest } = arranger;
  return {
    ...rest,
    version: BEATS_VERSION,
    tempoMap,
    signature: signature || { numerator: 4, denominator: 4 },
    ...(loop ? { loop: { ...loop, start: beat(loop.start), end: beat(loop.end) } } : {}),
    ...(locators
      ? { markers: locators.map(({ time, ...marker }) => ({ ...marker, beat: beat(time) })) }
      : {}),
    tracks: arranger.tracks.map((track) => ({
      ...track,
      ...(track.automation
        ? {
            automation: Object.fromEntries(
              Object.entries(track.automation).map(([target, points]) => [
                target,
                points.map(({ time, ...point }) => ({ ...point, beat: beat(time) })),
              ])
            ),
          }
        : {}),
      clips: track.clips.map(({ start, ...clip }) => ({
        ...clip,
        startBeat: beat(start),
        followsTempo: false,
      })),
    })),
  };
}

/** Version 2 back to version 1, for the old engine and the screens that still count seconds. */
export function toSecondsProject(project) {
  if (project?.version === 1) return project;
  if (project?.version !== BEATS_VERSION)
    throw new Error('Project contains invalid arrangement data.');
  const tempoMap = normalizeTempoMap(project.tempoMap);
  const seconds = (beat) => clean(beatToSeconds(tempoMap, beat));
  const { tempoMap: _map, signature: _signature, loop: _loop, markers, ...rest } = project;
  return {
    ...rest,
    version: 1,
    ...(markers
      ? { locators: markers.map(({ beat, ...marker }) => ({ ...marker, time: seconds(beat) })) }
      : {}),
    tracks: project.tracks.map((track) => ({
      ...track,
      ...(track.automation
        ? {
            automation: Object.fromEntries(
              Object.entries(track.automation).map(([target, points]) => [
                target,
                points.map(({ beat, ...point }) => ({ ...point, time: seconds(beat) })),
              ])
            ),
          }
        : {}),
      clips: track.clips.map(({ startBeat, followsTempo: _follows, ...clip }) => ({
        ...clip,
        start: seconds(startBeat),
      })),
    })),
  };
}
