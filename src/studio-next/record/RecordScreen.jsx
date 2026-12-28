// Record, made to work: the view over the shell's project, the recorder and the beat.
// Timing that is approximate until the engine records is listed in recorder.js.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActionBar, Header, TabStrip } from '../shell/Frame.jsx';
import { toMake } from '../shell/document.js';
import { keyNameOf } from '../shell/keyMenu.jsx';
import { Button, Menu, useMoreMarks } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';
import { buildPlan } from '../mix/plan.js';
import { autoPitchOn, chainOf, soundOf, withAutoPitch, withSound } from '../voice/project.js';
import { soundById } from '../voice/sounds.js';
import { ampOf, setAmp, soundChain, switchEffect } from '../guitar/guitarChain.js';
import { SOUNDS as GUITAR, SOUND_ORDER as GUITAR_ORDER } from '../guitar/sounds.js';
import { RecordView } from './RecordView.jsx';
import { arrangedItems, takeBlocks, useArrangedPlay } from './arrangedPlay.js';
import { TimingView, timingBar } from './TimingView.jsx';
import { countInMenu, deviceMenu, soundMenu, trackKindMenu, trackMenu } from './menus.js';
import { resample } from './parts.jsx';
import { STRINGS, cents, nearestString } from './pitch.js';
import { kindOfOutput } from './recorder.js';
import {
  addTake,
  covers,
  cutPasses,
  deleteTake,
  moveEdge,
  newTrack,
  nextNumber,
  pickPart,
  renameTake,
  segments,
  startOver,
  usesAudio,
  withTrack,
} from './takes.js';
import { peaksOf } from './takeStore.js';

const BAR = 4; // beats
const PEAKS_PER_SECOND = 40;
const NO_STATE = () => () => {};

const GUITAR_SOUNDS = GUITAR_ORDER.map((id) => ({ id, name: W[GUITAR[id].word] }));
const settings = (chain) => JSON.stringify(chain.map(({ fx, on, values }) => [fx, on, values]));
/** The guitar Sound a chain still is, or null once anything in it was changed. */
const guitarSoundOf = (chain) =>
  GUITAR_ORDER.find((id) => settings(soundChain(id)) === settings(chain)) ?? null;

const firstTrack = () => newTrack('voice-1', 'voice', W.voice);

/** The Make tracks as rows: drawn, not editable here. */
function beatRows(made, song, stateOf) {
  const wave = (bars, seed) =>
    Array.from(
      { length: Math.max(1, Math.round(bars * 8)) },
      (_, i) => 0.3 + ((i * seed) % 7) / 10
    );
  // As Arrange has it: the whole song while the track follows Make, else its blocks.
  const block = (id, seed) =>
    (song.make[id] ?? [{ start: 0, length: song.beats }]).map((b) => ({
      from: b.start / BAR + 1,
      to: (b.start + b.length) / BAR + 1,
      wave: wave(b.length / BAR, seed),
    }));
  const words = {
    beat: [W.beat, 'drm'],
    bass: [W.bassTrack, 'bas'],
    keys: [W.keys, 'key'],
  };
  return made.tracks.flatMap((track, i) => {
    const sounds =
      track.kind === 'beat'
        ? track.variations.some((v) => v.cells.some((row) => row.some(Boolean)))
        : track.notes.length > 0;
    const [name, stem] = words[track.id] || [W.beat, 'drm'];
    return sounds
      ? [
          {
            id: `make-${track.id}`,
            name,
            kind: name,
            stem,
            ...stateOf(track.id),
            blocks: block(track.id, i + 3),
          },
        ]
      : [];
  });
}

/** The beat as the instruments should hold it: a track that is not heard is emptied. */
function backingOf(made, heard) {
  return {
    ...made,
    tracks: made.tracks.map((track) =>
      heard(track.id)
        ? track
        : track.kind === 'beat'
          ? {
              ...track,
              variations: track.variations.map((v) => ({
                ...v,
                cells: v.cells.map((row) => row.map(() => null)),
              })),
            }
          : { ...track, notes: [] }
    ),
  };
}

/** A Make track's mute and solo: Mix's, or else Arrange's. */
function makeState(doc, id) {
  const mix = doc.mix?.tracks?.[id];
  const arranged = doc.arrangement?.songboard?.tracks?.[id];
  return {
    mute: mix?.mute ?? arranged?.muted ?? false,
    solo: mix?.solo ?? arranged?.solo ?? false,
  };
}

/** Kept where Mix and Arrange read them, so a track muted here is muted there and in Export. */
function withMakeState(doc, id, part) {
  const next = { ...makeState(doc, id), ...part };
  const arrangement = doc.arrangement ?? {
    version: 2,
    tempoMap: doc.tempoMap,
    signature: doc.signature,
    tracks: [],
  };
  const kept = arrangement.songboard?.tracks ?? {};
  return {
    ...doc,
    mix: {
      ...doc.mix,
      tracks: { ...doc.mix?.tracks, [id]: { ...doc.mix?.tracks?.[id], ...next } },
    },
    arrangement: {
      ...arrangement,
      songboard: {
        ...arrangement.songboard,
        tracks: { ...kept, [id]: { ...kept[id], muted: next.mute, solo: next.solo } },
      },
    },
  };
}

const EARS = 'songboard.ears';
const EARS_NEW = { me: 100, music: 100, click: 50, reverb: false };
const LOOP_PASSES = 60; // how far ahead the takes of a loop are scheduled

function keptEars() {
  try {
    return { ...EARS_NEW, ...JSON.parse(localStorage.getItem(EARS)) };
  } catch {
    return EARS_NEW;
  }
}

/** The project with `chain` as a track's effects, where Mix keeps them. */
const withChain = (doc, id, chain) => ({
  ...doc,
  mix: {
    ...doc.mix,
    tracks: { ...doc.mix?.tracks, [id]: { ...doc.mix?.tracks?.[id], chain } },
  },
});

/** Track id -> the racks of its chain, as mix/plan.js makes them for playing and export. */
const racksOf = (doc, ids, bpm) =>
  Object.fromEntries(
    buildPlan({
      tempo: bpm,
      pitchKey: { tonic: doc.key.tonic, mode: doc.key.mode },
      master: { level: 0 },
      tracks: ids.map((id) => ({ id, chain: chainOf(doc, id), level: 0, pan: 0 })),
    }).tracks.map((t) => [t.id, t.racks])
  );

const unsetSound = (doc, trackId) => doc.mix?.tracks?.[trackId]?.chain === undefined;

export function RecordScreen({
  session,
  sound,
  recorder,
  page = '',
  go,
  host,
  header,
  problem,
  said,
  overlay,
}) {
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  const rec = useSyncExternalStore(recorder?.subscribe ?? NO_STATE, () => recorder?.state ?? null);
  const doc = state.history.now;
  const record = doc.record;
  const bpm = doc.tempoMap[0].bpm;
  const barSeconds = (BAR * 60) / bpm;

  const [chosenId, setChosen] = useState(null);
  const [over, setOver] = useState(null);
  const [transport, setTransport] = useState({ playing: false, beat: 0, counting: 0 });
  const [phase, setPhase] = useState(null); // while recording: { from, loop, lead, track, countBeats }
  const [fold, setFold] = useState(null); // null follows the track; 'takes', 'tuner', 'none'
  const [part, setPart] = useState(0);
  const [allTakes, setAll] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [deleted, setDeleted] = useState(null);
  const [justIn, setJustIn] = useState(null);
  const [tune, setTune] = useState(null);
  const [string, setString] = useState(null);
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine !== false);
  const [loop, setLoop] = useState(null); // [first bar, the bar after the last] or off
  const [ears, setEars] = useState(keptEars);
  const root = useRef(null);
  const picker = useRef(null);
  const live = useRef({});
  const busy = useRef(false);
  useMoreMarks(root);

  // Files brought in are played and mixed here, never recorded onto.
  const sung = record.tracks.filter((t) => t.kind !== 'music');
  const tracks = sung.length ? sung : [firstTrack()];
  const music = record.tracks.filter((t) => t.kind === 'music');
  const track = tracks.find((t) => t.id === chosenId) || tracks[0];
  const made = toMake(doc);
  const takesCount = record.tracks.reduce((n, t) => n + t.takes.length, 0);
  const song = useArrangedPlay(doc);
  const lastBarUsed = Math.max(
    song.beats / BAR,
    ...record.tracks.flatMap((t) => t.takes.map((k) => k.to - 1))
  );
  const bars = Math.max(16, Math.ceil(lastBarUsed / 8) * 8);
  const mic = rec?.mic ?? 'off';
  const ms = rec?.timing.ms ?? null;
  const outKind = kindOfOutput(rec?.output);
  const listening =
    outKind === 'bluetooth'
      ? 'bluetooth'
      : ms != null && ms > 30
        ? 'late'
        : outKind === 'headphones'
          ? 'quick'
          : 'speakers';
  const tooLate = listening === 'late' || listening === 'bluetooth';

  const change = useCallback(
    (make, tag) =>
      session.commit((now) => {
        const next = make(now.record);
        return next === now.record ? now : { ...now, record: next };
      }, tag),
    [session]
  );
  const onTrack = (fn, tag) => change((r) => withTrack(r, track, fn), tag);

  // The microphone is asked for when Record is first shown, and let go when it is left.
  useEffect(() => {
    if (!recorder) return undefined;
    recorder.open();
    return () => recorder.close();
  }, [recorder]);
  useEffect(() => {
    if (tooLate && rec?.hear) recorder.setHear(false);
  }, [tooLate, rec?.hear, recorder]);
  useEffect(() => {
    const to = () => setOnline(navigator.onLine);
    addEventListener('online', to);
    addEventListener('offline', to);
    return () => {
      removeEventListener('online', to);
      removeEventListener('offline', to);
    };
  }, []);

  // What I hear, on the engine; left as it was for the other places.
  const canLevel = Boolean(sound?.rig && sound.levels);
  useEffect(() => {
    if (!canLevel) return undefined;
    sound.levels(ears);
    return () => sound.levels(EARS_NEW);
  }, [sound, canLevel, ears]);
  const setEar = (part) =>
    setEars((now) => {
      const next = { ...now, ...part };
      localStorage.setItem(EARS, JSON.stringify(next));
      return next;
    });

  // A recording the page was closed on becomes a take.
  useEffect(() => {
    if (!recorder) return;
    (async () => {
      for (const found of await recorder.recordings(doc.id)) {
        if (found.done || !(await recorder.idle(found.id))) continue;
        if (!found.meta) continue; // a file still being brought in
        const data = await recorder.samples(found.id);
        const now = session.state.history.now;
        if (now.id !== doc.id) return;
        if (data && !usesAudio(now.record, found.id)) place(found.meta, found.id, found.rate, data);
        if (data) await recorder.finish(found.id);
        else await recorder.forget(found.id);
      }
    })();
    // Once per project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder, doc.id]);

  /** The capture becomes takes of its track. */
  function place(meta, audio, rate, data) {
    const seconds = data.length / rate - meta.shift;
    const passes = cutPasses({
      audio,
      from: meta.from,
      seconds,
      barSeconds: (BAR * 60) / meta.bpm,
      shift: meta.shift,
      loop: meta.loop,
      lead: meta.lead,
      peaks: peaksOf(data, Math.max(1, Math.round((data.length / rate) * PEAKS_PER_SECOND))),
    });
    for (const take of passes)
      session.commit((d) => {
        const record = withTrack(d.record, meta.track, (t) => addTake(t, take));
        const next = { ...d, record };
        // A voice nobody has set is Clean vocal, with Auto Pitch on. It goes on the track's
        // chain, which is played and exported; the take itself is stored as it was sung.
        // A guitar with no chain yet gets the clean Sound, as the card shows it.
        if (meta.track.kind === 'guitar' && !d.mix?.tracks?.[meta.track.id]?.chain)
          return withChain(
            next,
            meta.track.id,
            soundChain('clean', (fx) => `${meta.track.id}-${fx}`)
          );
        return meta.track.kind === 'voice' && unsetSound(d, meta.track.id)
          ? withSound(next, meta.track.id, 'clean')
          : next;
      }, null);
    return passes.length;
  }

  // Audio of the takes, read once.
  const wanted = [...new Set(record.tracks.flatMap((t) => t.takes.map((k) => k.audio)))];
  const wantedKey = wanted.join();
  const read = wanted.filter((id) => rec?.buffers.has(id)).length;
  useEffect(() => {
    if (recorder) for (const id of wantedKey.split(',').filter(Boolean)) recorder.buffer(id);
  }, [recorder, wantedKey]);
  const [cancelled, setCancelled] = useState(false);
  const firstRead = useRef(false);
  if (read === wanted.length) firstRead.current = true;
  const loading = !firstRead.current && !cancelled && wanted.length > 0;
  const missing = (audio) => rec?.buffers.has(audio) && !rec.buffers.get(audio);
  const anyMissing = wanted.some(missing);

  // ------------------------------------------------------------ the beat and the takes
  useEffect(() => {
    if (!sound) return undefined;
    const off = sound.subscribe((message) => {
      if (message.type !== 'state') return;
      setTransport((t) => ({
        playing: message.playing,
        beat: message.beat,
        counting: message.counting,
        heard: t.heard || message.playing,
      }));
    });
    return () => {
      off();
      sound.transport({ playing: false });
      recorder?.stopPlaying();
    };
  }, [sound, recorder]);
  const soloed =
    record.tracks.some((t) => t.solo) || made.tracks.some((t) => makeState(doc, t.id).solo);
  const beatHeard = (id) => {
    const { mute, solo } = makeState(doc, id);
    return record.beat && !mute && (!soloed || solo);
  };
  // A Make track changed in Arrange is played as audio with the takes, not by its instrument.
  const playedLive = (id) => beatHeard(id) && !song.make[id];
  const madeKey = JSON.stringify([made, made.tracks.map((t) => playedLive(t.id))]);
  useEffect(() => {
    sound?.apply(backingOf(made, playedLive));
    // madeKey stands for both.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sound, madeKey]);

  /** Every take that should be heard from `beat`, as the recorder's player wants it. */
  function playList(beat, { only, without, until } = {}) {
    const from = beat / BAR;
    const heard = record.tracks.filter((t) => (soloed ? t.solo : !t.mute) && t.id !== without);
    // Listening to one take is not listening to the song.
    const changed = only
      ? []
      : [
          ...heard.filter((t) => song.takes[t.id]).map((t) => t.id),
          ...Object.keys(song.make).filter(beatHeard),
        ];
    const items = heard
      .filter((t) => only || !song.takes[t.id])
      .flatMap((t) =>
        (only && only.track === t.id ? only.segments : segments(t)).map((s) => ({
          ...s,
          track: t.id,
        }))
      )
      .flatMap(({ take, track: id, from: a, to: b }) => {
        const start = Math.max(a - 1, from);
        const end = Math.min(b - 1, until ?? Infinity);
        if (end - start <= 0) return [];
        return [
          {
            audio: take.audio,
            track: id,
            at: (start - from) * barSeconds,
            skip: take.skip + take.shift + (start - (take.from - 1)) * barSeconds,
            length: (end - start) * barSeconds,
          },
        ];
      });
    const end = Math.min(song.beats, until == null ? Infinity : until * BAR);
    return [...items, ...arrangedItems(song, changed, { from: beat, end, bpm })];
  }

  /** The takes from `beat` on, then round after round of `range`. */
  function roundAndRound(beat, range, options) {
    const length = (range[1] - range[0]) * barSeconds;
    const lead = ((range[1] - 1) * BAR - beat) * (60 / bpm);
    const list = playList(beat, { ...options, until: range[1] - 1 });
    const inside = playList((range[0] - 1) * BAR, { ...options, until: range[1] - 1 });
    for (let pass = 0; pass < LOOP_PASSES; pass += 1)
      list.push(...inside.map((i) => ({ ...i, at: i.at + lead + pass * length })));
    return list;
  }
  const beatsOf = (range) => [(range[0] - 1) * BAR, (range[1] - 1) * BAR];

  async function playFrom(at, { only, until, range = only ? null : loop } = {}) {
    if (!sound || !recorder) return;
    await Promise.all(wanted.map((id) => recorder.buffer(id)));
    sound.apply(backingOf(made, (id) => !only && playedLive(id)));
    // With the loop on, play starts inside it.
    const inside = range && at >= beatsOf(range)[0] && at < beatsOf(range)[1];
    const beat = range && !inside ? beatsOf(range)[0] : at;
    recorder.play(range ? roundAndRound(beat, range) : playList(beat, { only, until }), { beat });
    sound.transport({
      bpm,
      loop: range ? beatsOf(range) : null,
      // The song ends where Arrange and the export end it; past that, play on to the ruler's end.
      stopAt: range ? null : until ? until * BAR : beat < song.beats ? song.beats : bars * BAR,
      click: made.click,
      seek: beat,
      countIn: 0,
      playing: true,
    });
    setTransport({ playing: true, beat, counting: 0 });
  }
  const pause = () => {
    sound?.transport({ playing: false });
    recorder?.stopPlaying();
    setTransport((t) => ({ ...t, playing: false, counting: 0 }));
  };
  // Every recorded track plays through its own effects, where the engine can.
  const takeChainsKey = JSON.stringify(
    racksOf(
      doc,
      record.tracks.map((t) => t.id),
      bpm
    )
  );
  useEffect(() => {
    recorder?.setTakeChains?.(JSON.parse(takeChainsKey));
  }, [recorder, takeChainsKey]);
  // A pick, a mute, an effect or an undo while playing is heard at once.
  // The engine crossfades an effect that changes; only a track gaining or losing its chain
  // moves its takes, and needs them scheduled again.
  const chained = Object.entries(JSON.parse(takeChainsKey)).filter(([, racks]) => racks.length);
  const recordKey = JSON.stringify([record, chained.map(([id]) => id), song.version]);
  const playingNow = useRef(recordKey);
  useEffect(() => {
    if (playingNow.current === recordKey) return;
    playingNow.current = recordKey;
    if (transport.playing && !phase)
      recorder?.play(loop ? roundAndRound(transport.beat, loop) : playList(transport.beat), {
        beat: transport.beat,
      });
  });

  const fromBar = () => Math.min(bars, Math.floor(transport.beat / BAR) + 1);

  async function startRecording(loopBars) {
    if (!sound || mic !== 'ready' || busy.current) return;
    busy.current = true;
    try {
      pause();
      await Promise.all(wanted.map((id) => recorder.buffer(id)));
      const from = loopBars ? Math.max(1, loopBars[0] - 1) : fromBar();
      // A bar before a marked part is its count-in; from bar 1 there is none, so count.
      const countBeats = loopBars && loopBars[0] > 1 ? 0 : made.countIn * BAR;
      const countIn = (countBeats * 60) / bpm;
      const loop = loopBars ? [loopBars[0], loopBars[1]] : null;
      const lead = loopBars ? (loopBars[0] - from) * barSeconds : 0;
      const shift = recorder.shiftSeconds?.() ?? (ms ?? 0) / 1000;
      const meta = { track, from, bpm, loop, lead, shift };
      const start = (from - 1) * BAR;
      // Looped, the other takes are scheduled for each time round ahead of time.
      const list = loop
        ? roundAndRound(start, loop, { without: track.id })
        : playList(start, { without: track.id });
      sound.apply(backingOf(made, playedLive));
      const id = await recorder.start({ project: doc.id, meta, countIn });
      if (!id) return;
      recorder.play(
        list.map((i) => ({ ...i, at: i.at + countIn })),
        { beat: start, countIn }
      );
      sound.transport({
        bpm,
        loop: loop ? [(loop[0] - 1) * BAR, (loop[1] - 1) * BAR] : null,
        stopAt: null,
        click: made.countInOnly ? false : made.click,
        seek: start,
        countIn: countBeats,
        playing: true,
      });
      setTransport({ playing: true, beat: start, counting: countBeats });
      setDeleted(null);
      setJustIn(null);
      setPhase({ ...meta, id, countBeats });
    } finally {
      busy.current = false;
    }
  }

  async function stopRecording() {
    if (!phase || busy.current) return;
    busy.current = true;
    try {
      pause();
      const result = await recorder.stop();
      const meta = phase;
      setPhase(null);
      sound.transport({ playing: false, seek: (meta.from - 1) * BAR });
      setTransport((t) => ({ ...t, beat: (meta.from - 1) * BAR }));
      if (!result) return;
      const n = nextNumber(meta.track);
      // Into the project first (journaled at once), then marked as done.
      const added = place(meta, result.id, result.rate, result.data);
      if (added) {
        await recorder.finish(result.id);
        recorder.buffer(result.id);
        setJustIn(n + added - 1);
      } else await recorder.forget(result.id);
    } finally {
      busy.current = false;
    }
  }
  if (recorder) recorder.onLost = () => stopRecording();

  // ------------------------------------------------------------ the tuner
  const isGuitar = track.kind === 'guitar';
  const takesShown = track.takes.length > 1 || (track.takes.length === 1 && justIn == null);
  const openFold = phase ? null : fold === 'none' ? null : fold || (takesShown ? 'takes' : null);
  useEffect(() => {
    if (openFold !== 'tuner' || !recorder) return undefined;
    const id = setInterval(() => setTune(recorder.tuner()), 100);
    return () => clearInterval(id);
  }, [openFold, recorder]);

  // ------------------------------------------------------------ keys
  live.current = {
    recordPress: () => (phase ? stopRecording() : startRecording(loop ?? undefined)),
    playPress: () => (phase ? stopRecording() : transport.playing ? pause() : playFrom(fromBeat())),
    undo: session.undo,
    redo: session.redo,
  };
  function fromBeat() {
    return transport.beat >= bars * BAR - 0.01 ? 0 : transport.beat;
  }
  useEffect(() => {
    if (page) return undefined;
    const down = (event) => {
      if (event.target.closest?.('input, textarea')) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) live.current.redo();
        else live.current.undo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (key === 'r') live.current.recordPress();
      else if (key === ' ' && !event.target.closest?.('button')) {
        event.preventDefault();
        live.current.playPress();
      }
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, [page]);

  // ------------------------------------------------------------ what is shown
  const counting = phase && transport.counting > 0;
  const recording = phase && !counting;
  const elapsed = recording ? Math.max(0, rec.wave.length * 0.05 - phase.lead) : 0;
  const panel = loading
    ? 'loading'
    : mic === 'asking' || mic === 'off'
      ? 'asking'
      : mic === 'blocked'
        ? 'blocked'
        : mic === 'none'
          ? 'noinput'
          : counting
            ? 'counting'
            : recording
              ? rec.over
                ? 'tooloud'
                : 'recording'
              : openFold === 'takes' && track.takes.length
                ? allTakes || track.takes.length > 4
                  ? 'manytakes'
                  : 'takes'
                : openFold === 'tuner'
                  ? 'guitar'
                  : justIn != null && track.takes.some((t) => t.n === justIn)
                    ? 'aftertake'
                    : 'empty';
  const viewFold =
    panel === 'takes' || panel === 'manytakes' ? 'takes' : panel === 'guitar' ? 'tuner' : null;

  // Until something is recorded or chosen, the screen shows what the first take will get.
  const unset = !isGuitar && unsetSound(doc, track.id) && !track.takes.length;
  const soundId = unset ? 'clean' : (soundOf(doc, track.id) ?? null);
  const autoPitch = !isGuitar && (unset || autoPitchOn(doc, track.id));
  // A change before the first take starts from Clean vocal, as shown.
  const fromShown = (d) => (unset ? withSound(d, track.id, 'clean') : d);
  // ------------------------------------------------------------ the guitar's chain
  // The chain is kept where Mix keeps a track's effects (`mix.tracks[id].chain`), so what is set
  // on this card is what Mix shows, and the take under it stays as it was played. A guitar
  // track that has none yet is heard through the clean Sound.
  const usual = useMemo(
    () => (isGuitar ? soundChain('clean', (fx) => `${track.id}-${fx}`) : null),
    [isGuitar, track.id]
  );
  const chain = isGuitar ? (doc.mix?.tracks?.[track.id]?.chain ?? usual) : null;
  const setChain = (next) => session.commit((now) => withChain(now, track.id, next));
  const amp = chain ? ampOf(chain) : null;
  const isOn = (fx) => Boolean(chain?.some((e) => e.fx === fx && e.on));
  const guitarSound = chain ? guitarSoundOf(chain) : null;
  const soundName = isGuitar
    ? (GUITAR_SOUNDS.find((s) => s.id === guitarSound)?.name ?? W.soundOwn)
    : (soundById(soundId)?.name ?? W.soundOwn);

  // "Hear myself" goes through the track's chain, where the engine can (the fallback cannot).
  // Heard only: the take is stored as it was sung.
  const heardThrough = Boolean(recorder?.setMonitorChain);
  const heardDoc = chain ? withChain(doc, track.id, chain) : fromShown(doc);
  const racks = racksOf(heardDoc, [track.id], bpm)[track.id];
  const racksKey = JSON.stringify(racks);
  useEffect(() => {
    recorder?.setMonitorChain?.(JSON.parse(racksKey));
  }, [recorder, racksKey]);
  const stemOf = (t) => (t.kind === 'guitar' ? 'gtr' : 'vox');
  const kindOf = (t) => ({ guitar: W.guitar, music: W.music })[t.kind] ?? W.voice;
  const rows = [
    ...[...tracks, ...music].map((t) => ({
      id: t.id,
      name: t.name,
      kind: kindOf(t),
      stem: t.kind === 'music' ? t.stem : stemOf(t),
      mute: t.mute,
      solo: t.solo,
      blocks: song.takes[t.id]
        ? takeBlocks(t, song.takes[t.id], { barSeconds, resample, missing })
        : segments(t).map(({ take, from, to }) => {
            const total = take.to - take.from;
            const heights = take.peaks.slice(
              Math.floor(((from - take.from) / total) * take.peaks.length),
              Math.ceil(((to - take.from) / total) * take.peaks.length)
            );
            return {
              from,
              to,
              missing: missing(take.audio),
              wave: resample(heights, Math.max(1, Math.round((to - from) * 10))),
            };
          }),
    })),
    ...(record.beat ? beatRows(made, song, (id) => makeState(doc, id)) : []),
  ];

  const chosenPart = Math.min(part, Math.max(0, track.pick.length - 1));
  const takesView = () => {
    const shown = allTakes ? track.takes : track.takes.slice(-4);
    const waveOf = (take, i) => {
      if (!covers(track, take, i)) return null;
      const total = take.to - take.from;
      const a = Math.max(0, (track.edges[i] - take.from) / total);
      const b = Math.min(1, (track.edges[i + 1] - take.from) / total);
      const heights = take.peaks.slice(
        Math.floor(a * take.peaks.length),
        Math.ceil(b * take.peaks.length)
      );
      return resample(heights, 28);
    };
    const wavesOf = (take) => track.pick.map((_, i) => waveOf(take, i));
    return {
      edges: track.edges,
      pick: track.pick,
      chosenPart,
      earlier: track.takes.length - shown.length,
      pickWaves: track.pick.map((n, i) => {
        const take = track.takes.find((t) => t.n === n);
        return take ? waveOf(take, i) : null;
      }),
      rows: shown.map((t) => ({
        n: t.n,
        name: t.name,
        waves: wavesOf(t),
        renaming: renaming === t.n ? t.name || fill(W.takeN, t.n) : null,
        focus: renaming === t.n,
      })),
    };
  };

  const tunerView = () => {
    const target = string != null ? STRINGS[string] : tune ? nearestString(tune) : null;
    const off = tune && target ? cents(tune, target.hz) : null;
    return {
      string: target ? STRINGS.indexOf(target) : null,
      note: target?.name ?? '–',
      needle: off == null ? null : 50 + Math.max(-50, Math.min(50, off)),
      words:
        off == null
          ? W.pressRecordGuitar
          : Math.abs(off) <= 5
            ? W.tunerGood
            : off < 0
              ? W.tunerLow
              : W.tunerHigh,
    };
  };

  const position = transport.playing || transport.beat ? transport.beat : 0;
  const v = {
    panel,
    fold: viewFold,
    bars,
    tracks: rows,
    chosenId: track.id,
    showOne: !record.beat && takesCount === 0 && record.tracks.length <= 1,
    track: {
      name: track.name,
      kind: kindOf(track),
      voice: !isGuitar,
      sound: soundName,
      stem: stemOf(track),
    },
    amp: chain && {
      on: isOn('amp'),
      // The amp's Gain and Bright run 0 to 10; the card shows them as a percentage.
      gain: Math.round((amp?.values.gain ?? 0) * 10),
      bright: Math.round((amp?.values.bright ?? 0) * 10),
      echo: isOn('echo'),
      reverb: isOn('reverb'),
    },
    opening: { name: doc.name, done: read, of: wanted.length },
    recordingTo: recording ? [phase.from, phase.from + Math.max(0.1, elapsed / barSeconds)] : null,
    recordingWave: recording
      ? resample(rec.wave, Math.max(1, Math.round((elapsed / barSeconds) * 10)))
      : [],
    playhead: panel === 'loading' ? null : 1 + position / BAR,
    looping: Boolean(loop),
    range: loop
      ? [loop[0], loop[1] - 1]
      : viewFold === 'takes' && track.edges.length
        ? [track.edges[0], track.edges.at(-1) - 1]
        : null,
    level: rec?.level ?? 0,
    hold: rec?.hold ?? 0,
    quiet: (rec?.hold ?? 0) > 0.05 && rec.hold < 0.35,
    silent: (rec?.hold ?? 0) <= 0.05,
    inputWave: resample([...Array(90).fill(0.04), rec?.level ?? 0.04].slice(-90), 90),
    liveWave: phase
      ? [...rec.wave.slice(-120), ...Array(Math.max(0, 120 - rec.wave.length)).fill(0.04)]
      : [],
    liveAt: Math.min(100, ((rec?.wave.length ?? 0) / 120) * 100),
    hear: Boolean(rec?.hear),
    meLevel: ears.me,
    musicLevel: ears.music,
    clickLevel: ears.click,
    reverb: ears.reverb,
    countInOnly: Boolean(made.countInOnly),
    listening,
    line: false,
    micName: rec?.input ?? '',
    outName: rec?.output || W.microphone.replace(': {}', ''),
    shiftMs: ms,
    apLine: isGuitar
      ? null
      : // Without the engine nothing on this screen is heard through it: only what it does.
        [
          fill(W.autoPitchHint, keyNameOf(doc.key.tonic, doc.key.mode)),
          heardThrough && (rec?.hear && autoPitch ? W.autoPitchLive : W.autoPitchAfter),
        ]
          .filter(Boolean)
          .join(' '),
    // Measured by the timing check where it has been, else the browser's own estimate.
    hearMs: ms ?? recorder?.hearDelay() ?? null,
    autoPitch,
    takeNumber: phase ? nextNumber(track) : justIn,
    count: {
      beat: (((phase?.countBeats ?? 4) - Math.ceil(transport.counting || 0)) % BAR) + 1,
      of: BAR,
    },
    takes: viewFold === 'takes' ? takesView() : null,
    tuner: viewFold === 'tuner' ? tunerView() : null,
  };

  const setRow = (id, part) => {
    if (id.startsWith('make-'))
      return session.commit((d) => withMakeState(d, id.slice('make-'.length), part));
    const found = [...tracks, ...music].find((t) => t.id === id);
    return change((r) => withTrack(r, found, (t) => ({ ...t, ...part })));
  };
  const chooseInput = (anchor) => setOver({ kind: 'input', anchor });
  const chooseOutput = rec?.canChooseOutput
    ? (anchor) => setOver({ kind: 'output', anchor })
    : undefined;
  const speakers = rec?.outputs.find((d) => kindOfOutput(d.label) === 'speakers');
  const useSpeakers =
    rec?.canChooseOutput && speakers ? () => recorder.setOutput(speakers.id) : undefined;
  const on = {
    choose: phase
      ? undefined
      : (id) => {
          // Shown and silenced here; edited where they are made or mixed.
          if (id.startsWith('make-')) return go('/make');
          if (music.some((t) => t.id === id)) return go('/mix');
          setChosen(id);
          setFold(null);
          setJustIn(null);
          setAll(false);
        },
    sound: phase ? undefined : (anchor) => setOver({ kind: 'sound', anchor }),
    autoPitch:
      isGuitar || phase
        ? undefined
        : (is) => session.commit((d) => withAutoPitch(fromShown(d), track.id, is)),
    mute: (id, is) => setRow(id, { mute: is }),
    solo: (id, is) => setRow(id, { solo: is }),
    range: phase ? undefined : (a, b) => setLoop([a, b + 1]),
    addMusic: phase || !host.onAddFiles ? undefined : () => picker.current.click(),
    meLevel: canLevel ? (me) => setEar({ me }) : undefined,
    musicLevel: canLevel ? (value) => setEar({ music: value }) : undefined,
    clickLevel: canLevel ? (click) => setEar({ click }) : undefined,
    reverb: canLevel ? (reverb) => setEar({ reverb }) : undefined,
    addTrack: phase ? undefined : (anchor) => setOver({ kind: 'kind', anchor }),
    makeBeat: () => {
      change((r) => ({ ...r, beat: true }));
      go('/make');
    },
    cancelOpening: () => setCancelled(true),
    trackMenu: phase ? undefined : (anchor) => setOver({ kind: 'track', anchor }),
    hear: tooLate || !recorder ? undefined : (is) => recorder.setHear(is),
    showTakes: () => {
      setJustIn(null);
      setFold('takes');
    },
    hideTakes: () => setFold('none'),
    tuner: () => setFold('tuner'),
    hideTuner: () => setFold('none'),
    string: setString,
    amp:
      phase || !chain
        ? undefined
        : {
            on: (is) => setChain(switchEffect(chain, 'amp', is)),
            gain: (percent) => setChain(setAmp(chain, { gain: percent / 10 })),
            bright: (percent) => setChain(setAmp(chain, { bright: percent / 10 })),
            echo: (is) => setChain(switchEffect(chain, 'echo', is)),
            reverb: (is) => setChain(switchEffect(chain, 'reverb', is)),
          },
    tryAgain: () => recorder?.open(),
    chooseMic: rec?.inputs.length ? chooseInput : undefined,
    chooseInput: phase ? undefined : chooseInput,
    chooseOutput: phase ? undefined : chooseOutput,
    useSpeakers,
    timing: phase ? undefined : () => go('/record/timing'),
    countInOnly: (is) => session.commit((d) => ({ ...d, make: { ...d.make, countInOnly: is } })),
    rename: (n) => setRenaming(n),
    renamed: (n, name) => {
      setRenaming(null);
      onTrack((t) => renameTake(t, n, name === fill(W.takeN, n) ? '' : name));
    },
    pick: (i, n) => {
      setPart(i);
      onTrack((t) => pickPart(t, i, n));
    },
    edge: (k, bar) => onTrack((t) => moveEdge(t, k, bar), `edge:${track.id}:${k}`),
    hearTake: (n) => {
      const take = track.takes.find((t) => t.n === n);
      const [a, b] = [track.edges[chosenPart], track.edges[chosenPart + 1]];
      playFrom((a - 1) * BAR, {
        until: b - 1,
        only: {
          track: track.id,
          segments: [{ take, from: Math.max(a, take.from), to: Math.min(b, take.to) }],
        },
      });
    },
    deleteTake: (n) => {
      onTrack((t) => deleteTake(t, n));
      setDeleted(n);
    },
    earlier: () => setAll(true),
    redoPart: () => startRecording([track.edges[chosenPart], track.edges[chosenPart + 1]]),
    startOver: () => {
      onTrack(startOver);
      setFold(null);
    },
  };

  // ------------------------------------------------------------ notices, menus
  const notice = problem ? (
    <div role="alert" className="sb-notice sb-notice-trouble">
      <p>{problem}</p>
    </div>
  ) : rec?.error === 'storage' ? (
    <div role="alert" className="sb-notice sb-notice-trouble">
      <p>{W.saveFailed}</p>
    </div>
  ) : rec?.gaps > 0 ? (
    <div role="alert" className="sb-notice sb-notice-trouble">
      <p>
        <strong>{W.dropouts}</strong> <span>{fill(W.dropoutsCount, rec.gaps)}</span>
      </p>
      <Button>{W.settings}</Button>
    </div>
  ) : anyMissing ? (
    <div role="alert" className="sb-notice sb-notice-trouble">
      <p>{W.missingFile}</p>
      <Button tone="ink" onClick={host.onFindFiles}>
        {W.findFiles}
      </Button>
    </div>
  ) : deleted != null ? (
    <div role="status" className="sb-notice sb-notice-quiet">
      <p>{fill(W.takeDeleted, deleted)}</p>
      <Button
        onClick={() => {
          session.undo();
          setDeleted(null);
        }}
      >
        {W.undo}
      </Button>
    </div>
  ) : rec?.freeMinutes != null && rec.freeMinutes < 10 ? (
    <div role="alert" className="sb-notice sb-notice-caution">
      <p>{fill(W.storageLow, rec.freeMinutes)}</p>
      <Button onClick={host.onFreeSpace}>{W.freeSpace}</Button>
    </div>
  ) : said ? (
    <div role="status" className="sb-notice sb-notice-quiet">
      <p>{said}</p>
    </div>
  ) : !online ? (
    <div role="status" className="sb-notice sb-notice-quiet">
      <p>{W.offline}</p>
    </div>
  ) : null;

  const close = () => setOver(null);
  const picked = (fn) => () => {
    close();
    fn();
  };
  const addTrack = (kind) => {
    const n = record.tracks.length + 1;
    const next = newTrack(
      `${kind}-${Date.now().toString(36)}`,
      kind,
      kind === 'guitar' ? W.guitar : W.voice
    );
    if (tracks.some((t) => t.name === next.name)) next.name = `${next.name} ${n}`;
    // A guitar track starts with the clean Sound, written with the track so Mix shows it too.
    session.commit((now) => ({
      ...now,
      record: {
        ...now.record,
        tracks: [...withSung(now.record.tracks), next],
      },
      mix:
        kind === 'guitar'
          ? {
              ...now.mix,
              tracks: {
                ...now.mix?.tracks,
                [next.id]: { chain: soundChain('clean', (fx) => `${next.id}-${fx}`) },
              },
            }
          : now.mix,
    }));
    setChosen(next.id);
    setFold(kind === 'guitar' ? 'tuner' : null);
    setJustIn(null);
  };
  const toMakeFor = () => go('/make');
  // The voice track the screen shows before anything is recorded becomes a real one.
  function withSung(list) {
    return list.some((t) => t.kind !== 'music') ? list : [...tracks, ...list];
  }
  let menu = null;
  if (over?.kind === 'sound')
    menu = isGuitar
      ? soundMenu(
          guitarSound,
          (id) => setChain(soundChain(id, (fx) => `${track.id}-${fx}`)),
          { mix: () => go('/mix') },
          GUITAR_SOUNDS
        )
      : soundMenu(soundId, (id) => session.commit((d) => withSound(d, track.id, id)), {
          mix: () => go('/mix'),
        });
  else if (over?.kind === 'countin')
    menu = countInMenu(
      { bars: made.countIn, always: made.countAlways },
      {
        bars: (countIn) => session.commit((d) => ({ ...d, make: { ...d.make, countIn } })),
        always: (countAlways) =>
          session.commit((d) => ({ ...d, make: { ...d.make, countAlways } })),
      }
    );
  else if (over?.kind === 'kind')
    menu = trackKindMenu({
      voice: picked(() => addTrack('voice')),
      guitar: picked(() => addTrack('guitar')),
      bass: toMakeFor,
      keys: toMakeFor,
      beat: on.makeBeat,
    });
  else if (over?.kind === 'track')
    menu = trackMenu(track.name, {
      rename: () => setTimeout(() => setOver({ kind: 'trackname' })),
      changeKind: () => onTrack((t) => ({ ...t, kind: t.kind === 'guitar' ? 'voice' : 'guitar' })),
      duplicate: () =>
        change((r) => ({
          ...r,
          tracks: [
            ...withSung(r.tracks),
            { ...track, id: `${track.kind}-${Date.now().toString(36)}`, name: `${track.name} 2` },
          ],
        })),
      remove:
        tracks.length > 1
          ? () => {
              change((r) => ({ ...r, tracks: r.tracks.filter((t) => t.id !== track.id) }));
              setChosen(null);
            }
          : undefined,
    });
  else if (over?.kind === 'input' && rec)
    menu = deviceMenu(W.chooseMic, rec.inputs, rec.inputId, (id) => recorder.open(id));
  else if (over?.kind === 'output' && rec)
    menu = deviceMenu(fill(W.listeningOn, ''), rec.outputs, rec.outputId, (id) =>
      recorder.setOutput(id)
    );

  const rename = over?.kind === 'trackname' && (
    <div className="sb-scrim is-centre">
      <form
        className="sb-box"
        role="dialog"
        aria-modal="true"
        aria-label={W.renameTrack}
        onSubmit={(event) => {
          event.preventDefault();
          const name = new FormData(event.currentTarget).get('name').trim().slice(0, 40);
          if (name) onTrack((t) => ({ ...t, name }));
          close();
        }}
      >
        <h2>{W.renameTrack}</h2>
        <input
          name="name"
          aria-label={W.renameTrack}
          defaultValue={track.name}
          autoFocus
          data-made-up=""
        />
        <div className="sb-row">
          <Button tone="ink" type="submit" onClick={() => {}}>
            {W.done}
          </Button>
          <Button onClick={close}>{W.cancel}</Button>
        </div>
      </form>
    </div>
  );
  const above =
    overlay || rename || (menu && <Menu {...menu} anchor={over.anchor} onClose={close} />) || null;

  // ------------------------------------------------------------ the timing page
  const timing = rec?.timing;
  const timingState = !timing
    ? 'ready'
    : outKind === 'bluetooth'
      ? 'bluetooth'
      : timing.phase === 'listening'
        ? 'listening'
        : timing.ms != null && timing.phase !== 'failed'
          ? timing.ms <= 30
            ? 'quick'
            : 'late'
          : outKind === 'headphones'
            ? 'headphones'
            : 'ready';
  const timingOn = {
    start: mic === 'ready' ? () => recorder.check() : undefined,
    cancel: () => recorder.cancelCheck(),
    done: () => go('/record'),
    useSpeakers,
    chooseInput,
    chooseOutput,
    byHand: (value) => recorder.setShift(value),
  };
  useEffect(() => {
    if (page === 'timing') return () => recorder?.cancelCheck();
    return undefined;
  }, [page, recorder]);

  const bar =
    page === 'timing'
      ? timingBar(timingState, timing?.progress, timingOn)
      : panel === 'loading'
        ? null
        : {
            transport: phase ? 'recording' : 'full',
            status:
              panel === 'asking'
                ? W.micAskingStatus
                : panel === 'blocked'
                  ? W.micBlockedStatus
                  : panel === 'noinput'
                    ? W.noMicStatus
                    : counting
                      ? W.countingIn
                      : recording
                        ? fill(W.recordingTake, nextNumber(track))
                        : transport.playing
                          ? W.playing
                          : W.ready,
            line:
              !phase &&
              !transport.playing &&
              mic === 'ready' &&
              (panel === 'empty' || panel === 'guitar' || panel === 'aftertake')
                ? fill(W.recordsTo, track.name)
                : undefined,
            position: `${Math.floor(position / BAR) + 1}.${Math.floor(position % BAR) + 1}`,
            playing: transport.playing,
            click: made.click,
            countIn: fill(
              W.countIn,
              made.countIn === 0
                ? W.off
                : made.countIn === 1
                  ? W.oneBar
                  : fill(W.bars, made.countIn)
            ),
            loop: Boolean(loop),
            range: loop ? [loop[0], loop[1] - 1] : undefined,
            onLoop: phase
              ? undefined
              : (on) => {
                  if (transport.playing) pause();
                  // Four bars from where the playhead is, until the ruler is dragged.
                  const from = Math.min(bars - 3, fromBar());
                  setLoop(on ? [from, from + 4] : null);
                },
            canUndo: state.history.past.length > 0 && !phase,
            canRedo: state.history.future.length > 0 && !phase,
            onUndo: session.undo,
            onRedo: session.redo,
            onStart: () => {
              if (transport.playing) playFrom(0);
              else {
                sound?.transport({ seek: 0 });
                setTransport((t) => ({ ...t, beat: 0 }));
              }
            },
            onPlay: sound ? () => live.current.playPress() : undefined,
            onRecord: mic === 'ready' && sound ? () => live.current.recordPress() : undefined,
            onClick: (click) => session.commit((d) => ({ ...d, make: { ...d.make, click } })),
            onCountIn: (anchor) => setOver({ kind: 'countin', anchor }),
          };

  return (
    <div className="sb" ref={root}>
      <div className="sb-frame" inert={above ? '' : undefined}>
        <Header place="record" {...header} host={host} />
        {notice}
        <main className="sb-main">
          {page === 'timing' ? (
            <TimingView
              state={timingState}
              ms={timing?.ms}
              failed={timing?.phase === 'failed'}
              micName={rec?.input ?? ''}
              outName={rec?.output ?? ''}
              on={timingOn}
            />
          ) : (
            <RecordView v={v} on={on} />
          )}
        </main>
        {bar && <ActionBar {...bar} />}
        <TabStrip place="record" host={host} />
      </div>
      {above}
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept="audio/*"
        aria-label={W.addMusic}
        onChange={(event) => {
          const files = [...event.target.files];
          event.target.value = '';
          if (files.length) host.onAddFiles(files);
        }}
      />
    </div>
  );
}
