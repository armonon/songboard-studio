// The state behind Mix and Finish: the person's mix with its undo history, Mix help's
// proposal on top of it, and playback.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createWork } from '../export/work.js';
import { applyHelp } from './help.js';
import { buildPlan } from './plan.js';
import { createPlayer } from './sound.js';

/** A history of its own, for the page without the app (the shell has one for the project). */
export function useOwnHistory(initial) {
  const [history, setHistory] = useState({ past: [], now: initial, future: [] });
  const gesture = useRef(null);
  /** Change the mix. Changes with the same `key` in a row undo as one. */
  const edit = useCallback((change, key) => {
    const same = key && gesture.current === key;
    gesture.current = key ?? null;
    setHistory((h) => {
      const now = structuredClone(h.now);
      change(now);
      return { past: same ? h.past : [...h.past.slice(-99), h.now], now, future: [] };
    });
  }, []);
  const undo = useCallback(() => {
    gesture.current = null;
    setHistory((h) =>
      h.past.length
        ? { past: h.past.slice(0, -1), now: h.past.at(-1), future: [h.now, ...h.future] }
        : h
    );
  }, []);
  const redo = useCallback(() => {
    gesture.current = null;
    setHistory((h) =>
      h.future.length
        ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) }
        : h
    );
  }, []);
  return {
    now: history.now,
    edit,
    undo,
    redo,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}

/** `store`: { now, edit(change, key), undo, redo, canUndo, canRedo } over the mix. */
export function useStudio({ store, sources, sampleRate, looped = false }) {
  const [help, setHelp] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(looped);
  const [frame, setFrame] = useState(0);
  const [meters, setMeters] = useState({ tracks: {}, peak: 0 });
  const [loudness, setLoudness] = useState(null);
  const [trouble, setTrouble] = useState(null);
  const player = useRef(null);
  const starting = useRef(null);
  // Set by the Finish page: the Finish stage and a turn-down for comparing.
  const [master, setMaster] = useState({ finish: null, monitorDb: 0, before: false });

  const work = useMemo(() => createWork(sampleRate, sources), [sampleRate, sources]);
  useEffect(() => () => work.stop(), [work]);

  const { now: base, edit, undo, redo, canUndo, canRedo } = store;
  const applied = useMemo(
    () => (help ? applyHelp(base, help.changes, help.amount) : base),
    [base, help]
  );

  // What is heard: "Hear it before" plays the mix without Mix help, or without Finish.
  const plan = useMemo(() => {
    const heard = help?.before ? base : applied;
    const made = buildPlan(heard, { finish: master.before ? null : master.finish });
    // Before and after at one loudness: the louder one is turned down.
    let turn = master.monitorDb;
    if (help?.loud) {
      const down = Math.min(help.loud.before, help.loud.after);
      turn += down - (help.before ? help.loud.before : help.loud.after);
    }
    made.monitorDb = turn;
    return made;
  }, [applied, base, help, master]);

  const planNow = useRef(plan);
  planNow.current = plan;
  useEffect(() => player.current?.setPlan(plan), [plan]);
  useEffect(() => player.current?.load(sources), [sources]);
  useEffect(() => () => player.current?.dispose(), []);

  const play = useCallback(
    async (from) => {
      try {
        starting.current ??= createPlayer({
          sampleRate,
          onState: (state) => {
            setPlaying(state.playing);
            setFrame(state.frame);
            setMeters(state);
          },
          onError: (error) => setTrouble(error.message),
        }).then((made) => {
          made.load(sources);
          made.setPlan(planNow.current);
          player.current = made;
          return made;
        });
        const made = await starting.current;
        made.loop(loop);
        await made.play(from);
        setPlaying(true);
      } catch (error) {
        starting.current = null;
        setTrouble(error.message);
      }
    },
    [sampleRate, sources, loop]
  );
  const stop = useCallback(() => {
    player.current?.stop();
    setPlaying(false);
  }, []);
  const toStart = useCallback(() => {
    setFrame(0);
    if (playing) play(0);
  }, [playing, play]);
  useEffect(() => player.current?.loop(loop), [loop]);

  // The loudness of the whole song as it is now, for the master strip.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      work.run('loudness', { session: applied }).then(
        ({ lufs }) => current && setLoudness(lufs),
        (error) => current && setTrouble(error.message)
      );
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [applied, work]);

  return {
    base,
    session: applied,
    edit,
    undo,
    redo,
    canUndo,
    canRedo,
    help,
    setHelp,
    playing,
    play: () => play(frame),
    stop,
    toStart,
    loop,
    setLoop,
    frame,
    meters,
    loudness,
    setMaster,
    work,
    sources,
    sampleRate,
    trouble,
    setTrouble,
  };
}
