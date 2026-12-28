// Record follows Arrange: a track whose blocks were moved, trimmed or deleted there is drawn
// and played where Arrange has it (timeline/arranged.js, the description Mix and Finish use).
// Other tracks are Record's own, as before.
import { useMemo } from 'react';
import { RATE } from '../mix/format.js';
import { arrangedSong } from '../timeline/arranged.js';
import { useArrangedSound } from '../timeline/useArrangedSound.js';

const BAR = 4; // beats
let made = 0;

/** A strip's sound, shaped like an AudioBuffer for either recorder. */
export const asBuffer = ({ l, r, loop }) => {
  const sides = [l.subarray(0, loop), r.subarray(0, loop)];
  return {
    sampleRate: RATE,
    numberOfChannels: 2,
    length: sides[0].length,
    duration: sides[0].length / RATE,
    getChannelData: (c) => sides[c],
  };
};

/**
 * { beats, make, takes, sounds, version }: `make` and `takes` hold the blocks of the changed
 * tracks only; `sounds` is stripId -> the whole song of that track, empty until rendered.
 */
export function useArrangedPlay(doc) {
  const { make, tempoMap, key, record, arrangement, signature, mix } = doc;
  const song = useMemo(
    () => arrangedSong({ make, tempoMap, key, record, arrangement, signature, mix }),
    [make, tempoMap, key, record, arrangement, signature, mix]
  );
  // Nothing is rendered for a song nobody has arranged.
  const { sources } = useArrangedSound(song.edited ? doc : null);
  const changed = [...Object.keys(song.make), ...Object.keys(song.takes)].join();
  const rendered = useMemo(() => {
    made += 1;
    const ids = changed ? changed.split(',') : [];
    return {
      version: made,
      sounds: Object.fromEntries(
        ids.filter((id) => sources?.[id]).map((id) => [id, asBuffer(sources[id])])
      ),
    };
  }, [sources, changed]);
  return { ...song, ...rendered };
}

/** The changed tracks as items for the recorder's player, from `beat` to `end` (beats). */
export function arrangedItems(song, ids, { from, end, bpm, start = 0 }) {
  const seconds = (beats) => (beats * 60) / bpm;
  return ids.flatMap((id) => {
    const buffer = song.sounds[id];
    const skip = seconds(from);
    const length = Math.min(seconds(end - from), (buffer?.duration ?? 0) - skip);
    return buffer && length > 0
      ? [{ audio: `arranged:${id}:${song.version}`, buffer, track: id, at: start, skip, length }]
      : [];
  });
}

/** A changed take track's blocks as the Record screen draws them. */
export function takeBlocks(track, blocks, { barSeconds, resample, missing }) {
  return blocks.flatMap((b) => {
    const take = track.takes.find((t) => b.sourceId.endsWith(`:take${t.n}`));
    if (!take) return [];
    const whole = (take.to - take.from) * barSeconds;
    const at = (seconds) => Math.floor((seconds / whole) * take.peaks.length);
    const length = (b.length / BAR) * barSeconds;
    return [
      {
        from: b.start / BAR + 1,
        to: (b.start + b.length) / BAR + 1,
        missing: missing(take.audio),
        wave: resample(
          take.peaks.slice(at(b.offset), Math.max(at(b.offset) + 1, at(b.offset + length))),
          Math.max(1, Math.round((b.length / BAR) * 10))
        ),
      },
    ];
  });
}
