// The sound of every strip of the song as arranged, for Mix, Finish and Arrange alike: made
// again when the notes, the takes, the tempo, the key or the arrangement change.
import { useEffect, useMemo, useRef, useState } from 'react';
import { loadInstrumentModule } from '../instruments/instrumentHost.js';
import { RATE } from '../mix/format.js';
import { renderSources } from '../mix/makeSources.js';
import { heardTracks, resample, songSources } from '../mix/songSources.js';
import { createTakeStore } from '../record/takeStore.js';
import { toMake } from '../shell/document.js';
import { liveSources } from '../live/project.js';
import { arrangedSong } from './arranged.js';

/** The audio of the takes that are heard, at the mix's rate. Null until all are read. */
function useTakeAudio(record) {
  const wanted = [
    ...new Set(heardTracks(record).flatMap((t) => t.takes.map((take) => take.audio))),
  ].join('\n');
  const read = useRef(new Map());
  const [buffers, setBuffers] = useState(null);
  useEffect(() => {
    let here = true;
    const ids = wanted ? wanted.split('\n') : [];
    const store = ids.length ? createTakeStore() : null;
    Promise.all(
      ids.map(async (id) => {
        if (read.current.has(id)) return;
        const [info, data] = await Promise.all([store.get(id), store.channels(id)]).catch(() => []);
        const sides = info && data ? data.map((side) => resample(side, info.rate, RATE)) : null;
        read.current.set(id, sides && (sides.length > 1 ? sides : sides[0]));
      })
    ).then(() => here && setBuffers({ wanted, map: new Map(read.current) }));
    return () => {
      here = false;
    };
  }, [wanted]);
  return buffers?.wanted === wanted ? buffers.map : null;
}

/** `doc` may be null (no project yet). Returns { sources, failed }; sources null until made. */
export function useArrangedSound(doc) {
  const [instruments, setInstruments] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let here = true;
    loadInstrumentModule().then(
      (library) => here && setInstruments(library.x),
      () => here && setFailed(true)
    );
    return () => {
      here = false;
    };
  }, []);
  const { make, tempoMap, key, record, arrangement, signature } = doc ?? {};
  const bpm = tempoMap?.[0].bpm;
  const beat = record?.beat !== false;
  const arranged = useMemo(
    () => make && arrangedSong({ make, tempoMap, key, record, arrangement, signature }),
    [make, tempoMap, key, record, arrangement, signature]
  );
  // Only what changes a Make track's sound: its blocks and, with blocks, the song's length.
  const moved = arranged && Object.keys(arranged.make).length;
  const places = moved ? JSON.stringify([arranged.beats, arranged.make]) : '';
  const made = useMemo(
    () =>
      instruments &&
      make &&
      (beat ? renderSources(instruments, toMake({ make, tempoMap, key }), RATE, arranged) : {}),
    // `places` stands for `arranged`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [instruments, beat, make, tempoMap, key, places]
  );
  const buffers = useTakeAudio(record);
  // What is played of the takes; a mute or a solo does not make the sound again.
  const takes = JSON.stringify(
    [
      heardTracks(record).map((t) => [t.id, t.takes, t.edges, t.pick]),
      arranged?.edited && [arranged.beats, arranged.takes],
    ],
    (name, value) => (name === 'peaks' ? undefined : value)
  );
  const live = record?.tracks.some((t) => t.live);
  const cache = useRef(new Map());
  const [ready, setReady] = useState(null);
  const request = useMemo(
    () => (live && buffers ? { buffers, record, arranged, bpm } : null),
    // The string includes source identities, block positions and all automation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, buffers, takes, bpm]
  );
  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    liveSources(
      request.record,
      request.arranged,
      request.buffers,
      request.bpm,
      cache.current,
      undefined,
      () => cancelled
    ).then(
      (value) => {
        if (!cancelled) setReady({ request, value });
      },
      () => {
        if (!cancelled) setReady({ request, error: true });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [request]);
  const sources = useMemo(
    () => {
      if (!made || !buffers) return null;
      if (!live) return songSources(made, record, buffers, { bpm, rate: RATE, arranged });
      if (ready?.request !== request || !ready.value) return null;
      const rest = { ...record, tracks: record.tracks.filter((t) => !t.live) };
      return { ...songSources(made, rest, buffers, { bpm, rate: RATE, arranged }), ...ready.value };
    },
    // `takes` stands for `record` and `arranged`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [made, buffers, takes, bpm, live, request, ready]
  );
  return {
    sources,
    failed: failed || Boolean(request && ready?.request === request && ready.error),
    arranged,
  };
}
