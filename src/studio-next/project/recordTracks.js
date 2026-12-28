// What the Record screen has recorded, as arrangement tracks (timeline/model.js): one audio
// block for each run of a take that is picked. `record`: the project's `record` section.
// A block's `sourceId` is the recording's id in takeStore.js.
import { segments } from '../record/takes.js';

const BAR = 4; // beats
const EDGE = 0.008; // seconds: the fade at each end, as the Record screen plays it

export function recordTracks(record, bpm) {
  const barSeconds = (BAR * 60) / bpm;
  const edge = (EDGE * bpm) / 60;
  return (record?.tracks ?? []).map((track) => ({
    id: track.id,
    name: track.name,
    lane: 'audio',
    muted: track.mute,
    solo: track.solo,
    blocks: segments(track).map(({ take, from, to }, i) => ({
      id: `${track.id}-take-${i}`,
      start: (from - 1) * BAR,
      length: (to - from) * BAR,
      sourceId: take.audio,
      offset: take.skip + take.shift + (from - take.from) * barSeconds,
      gain: 0,
      fadeIn: edge,
      fadeOut: edge,
      repeat: 0,
      phase: 0,
    })),
  }));
}
