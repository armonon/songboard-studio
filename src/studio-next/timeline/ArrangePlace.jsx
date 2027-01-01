// The Arrange place at /studio/next/arrange: the timeline inside the shell's
// frame, over the shell's one project. `ArrangeView` is the screen itself, so
// the picture bench can draw it with the pictures' song.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActionBar, Header, TabStrip } from '../shell/Frame.jsx';
import { W } from '../shell/words.js';
import Timeline from './Timeline.jsx';
import { RATE } from '../mix/format.js';
import { buildPlan } from '../mix/plan.js';
import { toMix } from '../mix/shellProject.js';
import { createPlayer } from '../mix/sound.js';
import { fromShell, toShell } from './shellProject.js';
import { useArrangedSound } from './useArrangedSound.js';

export function ArrangeView({ header, bar, notice, overlay, timeline, root, player }) {
  return (
    <div className="sb" ref={root} data-player={player}>
      <div className="sb-frame" inert={overlay ? '' : undefined}>
        <Header {...header} />
        {notice}
        <main className="sb-main">
          <Timeline {...timeline} />
        </main>
        <ActionBar transport="listen" status={W.ready} {...bar} />
        <TabStrip host={header.host} />
      </div>
      {overlay}
    </div>
  );
}

const AT_REST = { playing: false, beat: 0, at: 0 };

// The part of every strip between two samples, for playing round Arrange's loop.
const between = (sources, from, to) => {
  const cut = (data) => {
    const out = new Float32Array(to - from);
    out.set(data.subarray(from, Math.min(to, data.length)));
    return out;
  };
  return Object.fromEntries(
    Object.entries(sources).map(([id, s]) => {
      const l = cut(s.l);
      return [id, { l, r: s.r === s.l ? l : cut(s.r), loop: to - from }];
    })
  );
};

/**
 * The playhead and Play. What plays is what Mix plays: the same strips of sound
 * (useArrangedSound), the same plan and the same player. `end`: the song's length in
 * beats. Looping plays just that part of each strip, round and round.
 */
function useTransport({ doc, loop, end, sources, makePlayer, root }) {
  const [playing, setPlaying] = useState(false);
  const [beat, setBeat] = useState(0);
  const [kind, setKind] = useState();
  const last = useRef(AT_REST);
  const player = useRef(null);
  const starting = useRef(null);
  const bpm = doc?.tempoMap[0].bpm ?? 120;
  const framesAt = useCallback((b) => Math.round((b * 60 * RATE) / bpm), [bpm]);
  const plan = useMemo(() => doc && buildPlan(toMix(doc)), [doc]);
  const from = loop?.start ?? 0;
  const to = loop?.end ?? 0;
  const heard = useMemo(
    () => sources && (to > from ? between(sources, framesAt(from), framesAt(to)) : sources),
    [sources, from, to, framesAt]
  );
  // What the state messages are read against; kept current without a new player.
  const now = useRef({});
  now.current = { plan, heard, from, to, end, bpm };

  const show = useCallback((at) => {
    last.current = { ...last.current, beat: at, at: performance.now() };
    setBeat(at);
  }, []);
  const stop = useCallback(() => {
    player.current?.stop();
    last.current = { ...last.current, playing: false };
    setPlaying(false);
    if (root.current) delete root.current.dataset.sounding;
  }, [root]);

  const onState = useCallback(
    (state) => {
      if (!last.current.playing || !state.playing) return;
      const { from: offset, to: until, end: songEnd, bpm: tempo } = now.current;
      const at = (state.frame * tempo) / (60 * RATE) + (until > offset ? offset : 0);
      last.current = { playing: true, beat: at, at: performance.now() };
      if (root.current)
        root.current.dataset.sounding = Object.entries(state.tracks)
          .filter(([, meter]) => meter.peak > 1e-4)
          .map(([id]) => id)
          .join(' ');
      if (!(until > offset) && at >= songEnd) {
        stop();
        show(songEnd);
      } else setBeat(Math.floor(at));
    },
    [stop, show, root]
  );

  // Leaving the place ends its player.
  useEffect(
    () => () => {
      player.current?.dispose();
      player.current = null;
      starting.current = null;
    },
    []
  );

  const play = useCallback(
    async (at) => {
      last.current = { playing: true, beat: at, at: performance.now() };
      setPlaying(true);
      setBeat(at);
      try {
        starting.current ??= makePlayer({
          sampleRate: RATE,
          onState,
          onError: (error) => console.error(error),
        });
        const made = await starting.current;
        player.current = made;
        setKind(made.kind ?? 'engine');
        const { heard: strips, plan: mix, from: offset, to: until } = now.current;
        const looping = until > offset;
        made.load(strips);
        made.setPlan(mix);
        made.loop(looping);
        if (!last.current.playing) return;
        await made.play(framesAt(last.current.beat - (looping ? offset : 0)));
      } catch (error) {
        starting.current = null;
        console.error(error);
        stop();
      }
    },
    [makePlayer, onState, framesAt, stop]
  );

  // An edit, or a change of the mix, while it plays.
  useEffect(() => {
    if (player.current && heard) player.current.load(heard);
  }, [heard]);
  useEffect(() => {
    if (player.current && plan) player.current.setPlan(plan);
  }, [plan]);
  // A loop drawn or taken away while it plays starts again from where it is.
  useEffect(() => {
    if (!last.current.playing || !player.current) return;
    const at = last.current.beat;
    play(to > from && (at < from || at >= to) ? from : at);
    // Only the loop itself starts it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to]);

  const getPlayheadBeat = useCallback(() => {
    const at = last.current;
    return at.playing ? at.beat + ((performance.now() - at.at) * bpm) / 60000 : at.beat;
  }, [bpm]);

  const plays = Boolean(sources) && end > 0;
  return {
    playing,
    beat,
    plays,
    player: kind,
    getPlayheadBeat,
    rewind: () => {
      if (playing) play(to > from ? from : 0);
      else show(0);
    },
    seek: (at) => {
      if (playing && to > from) play(at < from || at >= to ? from : at);
      // A player asked to start past the end stops by itself without saying so.
      else if (playing && at < end) play(at);
      else {
        if (playing) stop();
        show(at);
      }
    },
    toggle: () => {
      if (playing) return stop();
      let at = last.current.beat;
      if (to > from && (at < from || at >= to)) at = from;
      else if (!(to > from) && at >= end) at = 0;
      return play(at);
    },
  };
}

export function ArrangePlace({
  session,
  header,
  notice,
  overlay,
  assets,
  useSound = useArrangedSound,
  makePlayer = createPlayer,
}) {
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  const doc = state.history?.now;
  const shown = useMemo(() => doc && fromShell(doc, assets), [doc, assets]);
  // What is sounding is written on the screen's root, for the in-app check.
  const root = useRef(null);
  const { sources, arranged, failed } = useSound(doc);
  const transport = useTransport({
    doc,
    loop: shown?.project.loop,
    end: arranged?.beats ?? 0,
    sources,
    makePlayer,
    root,
  });

  // The edit is the difference from the project that was drawn.
  const drawn = useRef(shown);
  drawn.current = shown;
  const commit = useCallback(
    (next) => session.commit((now) => toShell(now, drawn.current.project, next), null),
    [session]
  );

  if (!shown) return null;
  const playhead = Math.min(transport.beat, shown.project.lengthBeats);
  const bpb = shown.project.beatsPerBar;
  return (
    <ArrangeView
      root={root}
      player={transport.player}
      header={header}
      notice={
        failed ? (
          <div role="alert" className="sb-notice">
            Could not prepare the audio. Check the source files.
          </div>
        ) : (
          notice
        )
      }
      overlay={overlay}
      bar={{
        edits: true,
        canUndo: state.history.past.length > 0,
        canRedo: state.history.future.length > 0,
        onUndo: session.undo,
        onRedo: session.redo,
        playing: transport.playing,
        position: `${Math.floor(playhead / bpb) + 1}.${Math.floor(playhead % bpb) + 1}`,
        onStart: transport.rewind,
        onPlay: transport.plays ? transport.toggle : undefined,
      }}
      timeline={{
        project: shown.project,
        sources: shown.sources,
        onCommit: commit,
        onSeek: transport.seek,
        playheadBeat: playhead,
        playing: transport.playing,
        getPlayheadBeat: transport.getPlayheadBeat,
      }}
    />
  );
}
