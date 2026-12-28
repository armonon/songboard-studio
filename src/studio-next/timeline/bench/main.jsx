// The timeline on made-up projects, inside the mock's header and bar.
//   ?scene=reference | takes | long      (&tracks=30&minutes=60 for long)
//   ?scene=arrange                       the app's Arrange screen on the pictures' song
//   &record=1                            a generated take grows on the first track
//   &play=1                              the playhead runs by itself
// window.bench lets a script drive it and read what it cost.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../fonts.css';
import '../../mock/blocks.css';
import { Shell } from '../../mock/Shell.jsx';
import '../../shell/shell.css';
import { ArrangeView } from '../ArrangePlace.jsx';
import { createLiveTake } from '../liveTake.js';
import { readSource } from '../sources.js';
import { W } from '../../mock/words.js';
import Timeline from '../Timeline.jsx';
import { referenceProject, takesProject, longProject } from '../generate.js';
import { commit, history, redo, undo } from '../model.js';
import { tempoMap } from '../grid.js';

const query = new URLSearchParams(location.search);
const scene = query.get('scene') ?? 'reference';
const number = (name, otherwise) => Number(query.get(name) ?? otherwise);

const made =
  scene === 'long'
    ? longProject({ tracks: number('tracks', 30), minutes: number('minutes', 60) })
    : scene === 'takes'
      ? takesProject()
      : referenceProject();

const api = { current: null };
const nothing = () => {};
const HOST = Object.fromEntries(
  ['Record', 'Make', 'Play', 'Arrange']
    .map((n) => [`on${n}Place`, nothing])
    .concat(
      ['onMix', 'onPlayMode', 'onArrange', 'onLibrary', 'onMore', 'onProject', 'onSettings'].map(
        (n) => [n, nothing]
      )
    )
);

// A take that arrives as it would from a microphone: 50 ms at a time.
function useGeneratedTake(on) {
  const [recording, setRecording] = useState(null);
  useEffect(() => {
    if (!on) return undefined;
    const rate = 48000;
    const take = createLiveTake(rate);
    const sound = { kind: 'generated', seed: 5, sampleRate: rate, length: rate * 600, step: 0.26 };
    const piece = new Float32Array(rate / 20);
    const began = performance.now();
    const timer = setInterval(() => {
      const due = Math.floor(((performance.now() - began) / 1000) * rate);
      while (take.length + piece.length <= due) {
        readSource(sound, take.length, piece);
        take.push(piece);
      }
    }, 50);
    setRecording({ trackId: 'vocal', start: 48, take });
    window.benchTake = take;
    return () => clearInterval(timer);
  }, [on]);
  return recording;
}

function Bench() {
  const [done, setDone] = useState(() => history(made.project));
  const [playing] = useState(query.get('play') === '1');
  const [seek, setSeek] = useState(24);
  const started = useRef(null);
  const tempo = useMemo(() => tempoMap(done.now.tempo), [done.now.tempo]);
  const getPlayheadBeat = useCallback(() => {
    started.current ??= performance.now();
    return tempo.beatAt(tempo.secondsAt(seek) + (performance.now() - started.current) / 1000);
  }, [tempo, seek]);
  window.bench = { api, project: () => done.now, steps: () => done.past.length };
  const recording = useGeneratedTake(query.get('record') === '1');
  const timeline = {
    project: done.now,
    sources: made.sources,
    onCommit: (next) => setDone((h) => commit(h, next)),
    onUndo: () => setDone(undo),
    onRedo: () => setDone(redo),
    onSeek: (beat) => {
      started.current = null;
      setSeek(beat);
    },
    playheadBeat: seek,
    playing,
    getPlayheadBeat,
    recording,
    initialChosen: scene === 'reference' || scene === 'arrange' ? ['vocal-9'] : [],
    initialOpen: scene === 'takes' ? ['vocal'] : [],
    api,
  };
  if (scene === 'arrange') {
    return (
      <ArrangeView
        header={{
          host: { ...HOST, saved: true },
          name: 'Night Ferry',
          tempo: 92,
          keyName: W.aMinor,
          onTempo: nothing,
          onTap: nothing,
          onKeyMenu: nothing,
        }}
        bar={{
          position: '7.1',
          onStart: nothing,
          onPlay: nothing,
          edits: true,
          canUndo: true,
          canRedo: true,
          onUndo: nothing,
          onRedo: nothing,
        }}
        timeline={timeline}
      />
    );
  }
  return (
    <Shell
      mode={W.modeArrange}
      place={null}
      bar={{ transport: 'listen', edits: true, status: W.ready, position: '7.1' }}
    >
      <Timeline {...timeline} />
    </Shell>
  );
}

createRoot(document.getElementById('root')).render(<Bench />);
