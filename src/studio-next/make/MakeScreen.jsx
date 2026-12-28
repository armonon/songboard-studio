// The Make place: what it holds, how it sounds and what each control does. `sound` is the
// small interface of sound.js; `host` gives the app's own handlers (see shell/Frame.jsx).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '../../fonts.css';
import '../mock/blocks.css';
import './make.css';
import { degreeNote } from '../instruments/starterNotes.js';
import { PAD_KEYS } from '../instruments/instrumentProtocol.js';
import { midiAvailable, openMidi } from '../instruments/midiInput.js';
import { ActionBar, Header, TabStrip } from '../shell/Frame.jsx';
import { keyMenu, keyNameOf } from '../shell/keyMenu.jsx';
import { clampTempo, useTap } from '../shell/tempo.js';
import { BeatView } from './BeatView.jsx';
import { NotesView } from './NotesView.jsx';
import { ChopPage } from './ChopPage.jsx';
import { Button, Choice, Data, Fader, Menu, Switch, Tabs, cx, useMoreMarks } from '../shell/ui.jsx';
import { W, fill, KIT_WORDS, PAD_WORDS, SOUND_WORDS } from '../shell/words.js';
import { cutStarts, findHits, mixDown, piecesOf } from './chop.js';
import {
  LETTERS,
  PAD_ORDER,
  addNotes,
  chainOf,
  change,
  changeNote,
  chordable,
  forTrack,
  clearNotes,
  clearVariation,
  copyBar,
  isEmptyVariation,
  loopBeats,
  newProject,
  placeInChain,
  recordHit,
  redo,
  removeNote,
  scaleOf,
  setBars,
  setHardness,
  setKey,
  spell,
  startHistory,
  starterCells,
  starterNotes,
  tidy,
  toggleInChain,
  toggleStep,
  trackOf,
  undo,
  withTrack,
} from './project.js';

const IDLE = { playing: false, beat: 0, counting: 0 };
const MAX_SECONDS = 120;
const barsWord = (n) => (n === 1 ? W.oneBar : fill(W.bars, n));
const snapWord = (snap) => (snap === 0.25 ? W.sixteenth : snap === 0.5 ? W.eighth : W.off);

/** The screen's own history, for the bench and the pictures; the app gives `data` instead. */
function useOwnProject(first) {
  const [history, setHistory] = useState(() => startHistory(first()));
  const commit = useCallback(
    (make, tag = null) => setHistory((h) => change(h, make(h.now), tag)),
    []
  );
  const back = useCallback(() => setHistory(undo), []);
  const forward = useCallback(() => setHistory(redo), []);
  return {
    project: history.now,
    commit,
    undo: back,
    redo: forward,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}

// `data`: { project, commit(make, tag), undo, redo, canUndo, canRedo } from the app.
// `overlay`: the app's own menu or box, over this screen.
export function MakeScreen({
  sound,
  host = {},
  initial = {},
  problem = null,
  onChange,
  data,
  overlay = null,
  autoPlay = false,
  onAutoPlayed,
}) {
  const own = useOwnProject(() => initial.project || newProject({ name: W.project }));
  const { project, commit, undo: undoChange, redo: redoChange, canUndo, canRedo } = data || own;
  const [trackId, setTrackId] = useState(initial.track || 'beat');
  const [page, setPage] = useState(initial.page || 'make');
  const [ui, setUi] = useState({ bar: 0, pad: 0, hard: false, padKeys: true, ...initial.ui });
  const [transport, setTransport] = useState(IDLE);
  const [recording, setRecording] = useState(false);
  const [menu, setMenu] = useState(null);
  const [note, setNote] = useState(initial.note ?? null);
  const [pressed, setPressed] = useState(() => new Set());
  const [error, setError] = useState('');
  const [sample, setSample] = useState(initial.sample || null);
  const [chop, setChop] = useState({
    range: null,
    by: 'hits',
    pieces: 16,
    chosen: 0,
    moved: null,
    ...initial.chop,
  });
  const [sampling, setSampling] = useState(null);
  const root = useRef(null);
  useMoreMarks(root);

  const track = trackOf(project, trackId) || project.tracks[0];
  const loop = loopBeats(project);
  const live = useRef({});
  const onUi = (part) => setUi((now) => ({ ...now, ...part }));

  // ---------------------------------------------------------------- sound
  // A chopped beat's audio goes to the instruments first: after a reload, or a change of
  // project, they do not have it yet.
  const sentAudio = useRef(null);
  useEffect(() => {
    const chopped = project.tracks.find((t) => t.sample);
    if (!sound || !chopped || sentAudio.current === chopped.sample.channels) return;
    sentAudio.current = chopped.sample.channels;
    sound.sample(chopped, chopped.sample.rate, chopped.sample.channels);
  }, [sound, project]);
  useEffect(() => sound?.apply(project), [sound, project]);
  // Leaving the screen (another place, another project) stops what it started.
  useEffect(() => () => sound?.transport({ playing: false }), [sound]);
  useEffect(() => onChange?.(project), [onChange, project]);

  const settings = useMemo(
    () => ({
      bpm: project.tempo,
      loop: project.loop || recording ? [0, loop] : null,
      stopAt: project.loop || recording ? null : loop,
      click: project.click,
    }),
    [project.tempo, project.loop, project.click, recording, loop]
  );
  useEffect(() => sound?.transport(settings), [sound, settings]);

  const flash = useCallback((key) => {
    setPressed((s) => new Set(s).add(key));
    setTimeout(
      () =>
        setPressed((s) => {
          const next = new Set(s);
          next.delete(key);
          return next;
        }),
      140
    );
  }, []);

  // ---------------------------------------------------------------- recording
  // Each press and release is told where the transport was when it took effect. That, less
  // what the browser says the way out takes, is when the player meant it.
  const pending = useRef(new Map()); // tag -> what was played
  const open = useRef(new Map()); // note -> { beat, velocity }
  const take = useRef(0);
  const onPlayed = useCallback(
    (message) => {
      const what = pending.current.get(message.tag);
      if (!what) return;
      pending.current.delete(message.tag);
      const { project: now, loop: length, recording: on } = live.current;
      if (!on) return;
      const early = !message.playing && message.counting > 0 && message.counting < 0.25;
      if (!message.playing && !early) return;
      const late = ((sound.outputDelay?.() || 0) * now.tempo) / 60;
      const beat = early ? 0 : (((message.beat - late) % length) + length) % length;
      const tag = `record-${take.current}`;
      const target = trackOf(now, what.track);
      if (!target) return;
      if (target.kind === 'beat') {
        if (what.on) commit((p) => recordHit(p, what.track, what.pad, beat, what.velocity), tag);
        return;
      }
      if (what.on) {
        open.current.set(what.note, { beat, velocity: what.velocity });
        return;
      }
      const from = open.current.get(what.note);
      if (!from) return;
      open.current.delete(what.note);
      const own = target.bars * 4;
      const held = (((beat - from.beat) % length) + length) % length;
      const at = Math.round((from.beat % own) * 10000) / 10000;
      const long = Math.round(Math.max(0.0625, Math.min(own - at, held)) * 10000) / 10000;
      commit(
        (p) =>
          addNotes(p, what.track, [
            {
              note: what.note,
              beat: at,
              length: long,
              velocity: from.velocity,
              played: { beat: at, length: long },
            },
          ]),
        tag
      );
    },
    [commit, sound]
  );

  useEffect(
    () =>
      sound?.subscribe((message) => {
        if (message.type === 'state') setTransport(message);
        else if (message.type === 'played') onPlayed(message);
        else if (message.type === 'error') setError(W.soundFailed);
      }),
    [sound, onPlayed]
  );

  // ---------------------------------------------------------------- playing by hand
  const playPad = useCallback(
    (pad, velocity = 0.9) => {
      const { track: on } = live.current;
      if (!sound || on.kind !== 'beat') return;
      onUi({ pad });
      flash(pad);
      const tag = sound.press(on, 36 + pad, velocity);
      pending.current.set(tag, { on: true, track: on.id, pad, velocity });
    },
    [sound, flash]
  );
  const holding = useRef(new Map()); // the note asked for -> the notes it became
  const noteDown = useCallback(
    (asked, velocity = 0.8) => {
      const { track: on, project: now } = live.current;
      if (!sound || on.kind !== 'notes' || holding.current.has(asked)) return;
      const notes = spell(forTrack(now, on), asked);
      holding.current.set(asked, { on, notes });
      for (const n of notes) {
        const tag = sound.press(on, n, velocity);
        pending.current.set(tag, { on: true, track: on.id, note: n, velocity });
      }
    },
    [sound]
  );
  const noteUp = useCallback(
    (asked) => {
      const held = holding.current.get(asked);
      if (!held) return;
      holding.current.delete(asked);
      for (const n of held.notes) {
        const tag = sound.release(held.on, n);
        pending.current.set(tag, { on: false, track: held.on.id, note: n });
      }
    },
    [sound]
  );

  // ---------------------------------------------------------------- transport
  const rewind = () => {
    sound?.transport({ rewind: true });
    if (!transport.playing) setTransport((t) => ({ ...t, beat: 0 }));
  };
  const stopRecording = () => {
    setRecording(false);
    open.current.clear();
  };
  const play = () => {
    if (!sound) return;
    if (transport.playing) {
      stopRecording();
      sound.transport({ playing: false });
      setTransport((t) => ({ ...t, playing: false, counting: 0 }));
      return;
    }
    const ended = !project.loop && transport.beat >= loop - 0.01;
    const count = project.countAlways ? project.countIn * 4 : 0;
    sound.transport({
      ...settings,
      playing: true,
      rewind: ended || count > 0,
      countIn: count,
    });
    setTransport((t) => ({ ...t, playing: true }));
  };
  const midi = useRef(null);
  const connectMidi = useCallback(async () => {
    if (midi.current || !midiAvailable()) return;
    midi.current = true;
    try {
      midi.current = await openMidi(({ on, note: n, velocity }) => {
        const { track: here } = live.current;
        if (here.kind === 'beat') {
          if (on && n >= 36 && n < 52) playPad(n - 36, velocity);
        } else if (on) noteDown(n, velocity);
        else noteUp(n);
      });
    } catch {
      midi.current = null;
    }
  }, [playPad, noteDown, noteUp]);
  useEffect(() => () => midi.current?.close?.(), []);
  const record = () => {
    if (!sound) return;
    if (recording) {
      stopRecording();
      return;
    }
    connectMidi();
    take.current += 1;
    pending.current.clear();
    setRecording(true);
    sound.transport({
      bpm: project.tempo,
      loop: [0, loop],
      stopAt: null,
      click: project.click,
      rewind: true,
      countIn: project.countIn * 4,
      playing: true,
    });
    setTransport((t) => ({ ...t, playing: true, beat: 0, counting: project.countIn * 4 }));
  };

  const setTempo = (tempo, tag = 'tempo') =>
    commit((p) => ({ ...p, tempo: clampTempo(tempo) }), tag);
  const tap = useTap((bpm) => setTempo(bpm));

  // ---------------------------------------------------------------- computer keys
  live.current = { project, track, loop, recording, undo: undoChange, redo: redoChange };
  useEffect(() => {
    const typing = (target) => target.closest?.('input, textarea, [role="menu"]');
    const ascending = () => {
      const { project: now, track: on } = live.current;
      const low = (on.id === 'bass' ? 24 : 36) + now.key;
      return PAD_KEYS.split('').map((_, i) => degreeNote(now.key, scaleOf(now), i, low - now.key));
    };
    const byKey = new Map();
    const down = (event) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        live.current[event.shiftKey ? 'redo' : 'undo']();
        return;
      }
      if (command || event.altKey || typing(event.target) || page !== 'make') return;
      const index = PAD_KEYS.indexOf(event.key.toUpperCase());
      if (index < 0 || !ui.padKeys || event.repeat) return;
      event.preventDefault();
      if (live.current.track.kind === 'beat') playPad(index);
      else {
        const n = ascending()[index];
        byKey.set(event.code, n);
        noteDown(n);
      }
    };
    const up = (event) => {
      if (byKey.has(event.code)) noteUp(byKey.get(event.code));
      byKey.delete(event.code);
    };
    const away = () => {
      for (const n of byKey.values()) noteUp(n);
      byKey.clear();
    };
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    addEventListener('blur', away);
    return () => {
      removeEventListener('keydown', down);
      removeEventListener('keyup', up);
      removeEventListener('blur', away);
    };
  }, [ui.padKeys, page, playPad, noteDown, noteUp]);

  // ---------------------------------------------------------------- chop
  const frames = sample ? sample.channels[0].length : 0;
  const range = chop.range || [0, frames];
  const starts = useMemo(() => {
    if (!sample) return [];
    if (chop.moved) return chop.moved;
    const [from, to] = range;
    const hits =
      chop.by === 'hits' && sound?.library
        ? findHits(sound.library.x, mixDown(sample.channels, from, to), sample.rate)
        : initial.hits || [];
    return cutStarts({
      by: chop.by,
      pieces: chop.pieces,
      from,
      to,
      rate: sample.rate,
      bpm: project.tempo,
      hits,
    });
  }, [sample, chop.by, chop.pieces, chop.moved, range[0], range[1], project.tempo, sound]); // eslint-disable-line react-hooks/exhaustive-deps
  const audio = useRef(null);
  const [heard, setHeard] = useState(initial.heard ?? -1);
  const hear = (from, to) => {
    const context = sound?.context;
    if (!context || !sample || to <= from) return;
    context.resume();
    audio.current?.stop();
    const buffer = context.createBuffer(sample.channels.length, to - from, sample.rate);
    sample.channels.forEach((c, i) => buffer.copyToChannel(c.subarray(from, to), i));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    audio.current = source;
  };
  const load = async (data, name) => {
    try {
      const decoded = await sound.context.decodeAudioData(data);
      const length = Math.min(decoded.length, MAX_SECONDS * decoded.sampleRate);
      const channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, i) =>
        decoded.getChannelData(i).slice(0, length)
      );
      setSample({ name, rate: decoded.sampleRate, channels });
      setChop((c) => ({ ...c, range: null, moved: null, chosen: 0 }));
      setError('');
    } catch {
      setError(W.fileFailed);
    }
  };
  const recordSample = async () => {
    if (sampling) {
      sampling.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const parts = [];
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.onstop = async () => {
        for (const t of stream.getTracks()) t.stop();
        setSampling(null);
        load(await new Blob(parts).arrayBuffer(), W.recording);
      };
      recorder.start();
      setSampling(recorder);
    } catch {
      setError(W.noMic);
    }
  };
  const chopActions = {
    back: () => setPage('make'),
    file: async (file) => load(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, '')),
    record: recordSample,
    by: (by) => setChop((c) => ({ ...c, by, moved: null, chosen: 0 })),
    piecesMenu: (anchor) => setMenu({ kind: 'pieces', anchor }),
    stretch: (end, frame) =>
      setChop((c) => {
        const [from, to] = c.range || [0, frames];
        const least = Math.round(sample.rate / 10);
        const next = end
          ? [from, Math.max(from + least, Math.min(frames, frame))]
          : [Math.min(to - least, Math.max(0, frame)), to];
        return { ...c, range: next, moved: null };
      }),
    moveCut: (i, frame) =>
      setChop((c) => {
        const now = [...(c.moved || starts)];
        const least = Math.round(sample.rate / 100);
        now[i] = Math.max(now[i - 1] + least, Math.min((now[i + 1] ?? range[1]) - least, frame));
        return { ...c, moved: now };
      }),
    pad: (i) => {
      const piece = piecesOf(starts, range[1])[i];
      if (!piece) return;
      setChop((c) => ({ ...c, chosen: i }));
      setHeard(i);
      setTimeout(() => setHeard(-1), 140);
      hear(piece.start, piece.end);
    },
  };
  const usePads = () => {
    const slices = piecesOf(starts, range[1]);
    const rate = sample.rate;
    const channels = sample.channels.map((c) => c.slice());
    const made = {
      id: 'beat2',
      kind: 'beat',
      slices,
      sample: { name: sample.name, rate, channels },
      kit: 0,
      pads: Array.from({ length: 16 }, () => ({ level: 0, tune: 0, sound: null })),
      chain: null,
      variations: Array.from({ length: 4 }, () => ({
        bars: 2,
        cells: Array.from({ length: 16 }, () => Array(64).fill(null)),
      })),
      chosen: 0,
    };
    commit((p) => ({ ...p, tracks: [...p.tracks.filter((t) => t.id !== 'beat2'), made] }));
    setTrackId('beat2');
    onUi({ pad: 0, bar: 0 });
    setPage('make');
  };

  // The app's "play at once" (Make a beat): once, when the sound is there.
  useEffect(() => {
    if (!autoPlay || !sound) return;
    sound.transport({ ...settings, playing: true, rewind: true, countIn: 0 });
    setTransport((t) => ({ ...t, playing: true }));
    onAutoPlayed?.();
  }, [autoPlay, sound, settings, onAutoPlayed]);

  // ---------------------------------------------------------------- what is on the screen
  const keyName = keyNameOf(project.key, project.mode);
  const isBeat = track.kind === 'beat';
  const variation = isBeat ? track.variations[track.chosen] : null;
  const empty = isBeat ? isEmptyVariation(variation) : track.notes.length === 0;
  const beat = transport.beat || 0;
  const counting = transport.counting > 0.001;

  let now = -1;
  const lit = new Set([...pressed]);
  if (isBeat && transport.playing && !counting) {
    const place = placeInChain(track, beat);
    if (place.variation === track.chosen) {
      const step = Math.floor(place.beat * 4 + 1e-6);
      const first = Math.min(ui.bar, variation.bars - 1) * 16;
      if (step >= first && step < first + 16) now = step - first;
      variation.cells.forEach((row, pad) => row[step] && lit.add(pad));
    }
  }

  const starter = useMemo(() => JSON.stringify(starterCells()), []);
  const untouched =
    trackId === 'beat' &&
    !ui.hard &&
    JSON.stringify(project.tracks[0].variations[0].cells) === starter;
  const status = recording
    ? counting
      ? W.countingIn
      : W.recording
    : !transport.playing
      ? W.ready
      : counting
        ? W.countingIn
        : isBeat && untouched
          ? W.starterPlaying
          : W.playing;
  const position = `${Math.floor(beat / 4) + 1}.${Math.floor(beat % 4) + 1}`;

  const clear = () =>
    commit((p) => (isBeat ? clearVariation(p, track.id) : clearNotes(p, track.id)));
  const tidyNow = () => commit((p) => tidy(p, track.id));
  // As the approved pictures: Tidy timing is offered whenever there is a grid to tidy to.
  const canTidy = project.snap > 0;
  const openMenu = (kind) => (anchor) => setMenu({ kind, anchor });

  const names = { beat: W.beat, bass: W.bassTrack, keys: W.keys };
  const tabs = project.tracks.map((t) => ({
    key: t.id,
    label:
      t.id === 'beat2' ? (
        <>
          {W.beat} <Data>2</Data>
        </>
      ) : (
        names[t.id]
      ),
  }));

  const swingFader = (className) => (
    <Fader
      className={className}
      label={W.swing}
      value={project.swing}
      min={50}
      max={75}
      text={fill(W.percent, project.swing)}
      onChange={(swing) => commit((p) => ({ ...p, swing }), 'swing')}
    />
  );

  const head = (
    <div className="sb-make-head">
      <Tabs
        spoken={W.tracks}
        items={tabs}
        chosen={track.id}
        onChoose={(id) => {
          setTrackId(id);
          setNote(null);
          onUi({ bar: 0 });
        }}
      />
      <Button spoken={W.addTrackSpoken} onClick={host.onAddTrack}>
        {W.addTrack}
      </Button>
      <div className="sb-make-tools">
        {isBeat ? (
          <>
            <Choice off={Boolean(track.slices)} onOpen={openMenu('kit')}>
              {fill(W.kit, track.slices ? track.sample.name : KIT_WORDS[track.kit])}
            </Choice>
            <Choice onOpen={openMenu('length')}>
              {fill(W.lengthValue, barsWord(variation.bars))}
            </Choice>
            {swingFader('sb-swing sb-tool-extra')}
          </>
        ) : (
          <>
            <Choice
              spoken={fill(W.soundSpoken, names[track.id], SOUND_WORDS[track.sound])}
              onOpen={openMenu('sound')}
            >
              {fill(W.sound, SOUND_WORDS[track.sound])}
            </Choice>
            <Switch
              on={project.scaleLock}
              onChange={(scaleLock) => commit((p) => ({ ...p, scaleLock }))}
            >
              {W.scaleLock}
            </Switch>
            <Switch
              on={project.chords && chordable(track)}
              off={!chordable(track)}
              className="sb-tool-extra"
              onChange={(chords) => commit((p) => ({ ...p, chords }))}
            >
              {W.chords}
            </Switch>
            <Choice className="sb-tool-extra" onOpen={openMenu('length')}>
              {fill(W.lengthValue, barsWord(track.bars))}
            </Choice>
          </>
        )}
        <Choice className="sb-tool-extra" onOpen={openMenu('snap')}>
          {fill(W.snap, snapWord(project.snap))}
        </Choice>
        <Button className="sb-tool-extra" off={!canTidy} onClick={tidyNow}>
          {W.tidyTiming}
        </Button>
        <button
          type="button"
          className="sb-btn sb-btn-plain sb-toolmore"
          aria-haspopup="menu"
          onClick={(e) => openMenu('more')(e.currentTarget)}
        >
          {W.more}
          <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
            <path d="M0 0h10L5 6z" />
          </svg>
        </button>
        <span className="sb-spacer" />
        {isBeat ? (
          <>
            <Button off={empty} className="sb-tool-extra" onClick={clear}>
              {W.clear}
            </Button>
            <Button className="sb-tool-phone-extra" onClick={() => setPage('chop')}>
              {W.chop}
            </Button>
          </>
        ) : (
          <Switch on={ui.padKeys} className="sb-padkeys" onChange={(padKeys) => onUi({ padKeys })}>
            {W.padKeys}
          </Switch>
        )}
      </div>
    </div>
  );

  // ---------------------------------------------------------------- menus
  const snapItems = [0.25, 0.5, 0].map((snap) => ({
    text: snapWord(snap),
    chosen: project.snap === snap,
    onPick: () => commit((p) => ({ ...p, snap })),
  }));
  const lengthItems = () => {
    const bars = isBeat ? [1, 2, 4] : [1, 2, 4, 8];
    const own = isBeat ? variation.bars : track.bars;
    return [
      ...bars.map((n) => ({
        text: barsWord(n),
        chosen: own === n,
        onPick: () => commit((p) => setBars(p, track.id, n)),
      })),
      ...(isBeat
        ? [
            W.variations,
            ...LETTERS.map((letter, i) => ({
              text: letter,
              data: true,
              spoken: fill(W.variationN, letter),
              chosen: chainOf(track).includes(i),
              stay: true,
              onPick: () => commit((p) => toggleInChain(p, track.id, i)),
            })),
          ]
        : []),
    ];
  };
  const menuItems = () => {
    if (menu.kind === 'kit')
      return {
        label: W.pads,
        items: KIT_WORDS.map((text, kit) => ({
          text,
          chosen: track.kit === kit,
          onPick: () =>
            commit((p) =>
              withTrack(p, track.id, (t) => ({
                kit,
                pads: t.pads.map((pad) => ({ ...pad, sound: null })),
              }))
            ),
        })),
      };
    if (menu.kind === 'length') return { label: W.length, items: lengthItems() };
    if (menu.kind === 'snap')
      return { label: fill(W.snap, snapWord(project.snap)), items: snapItems };
    if (menu.kind === 'sound')
      return {
        label: W.soundMenu,
        items: SOUND_WORDS.map((text, preset) => ({
          text,
          chosen: track.sound === preset,
          onPick: () => commit((p) => withTrack(p, track.id, () => ({ sound: preset }))),
        })),
      };
    if (menu.kind === 'swap') {
      const own = track.pads[ui.pad].sound ?? track.kit * 16 + ui.pad;
      return {
        label: W.swapSound,
        items: KIT_WORDS.flatMap((kitWord, kit) => [
          kitWord,
          ...PAD_ORDER.map((i) => ({
            text: PAD_WORDS[i],
            spoken: `${kitWord} ${PAD_WORDS[i]}`,
            chosen: own === kit * 16 + i,
            onPick: () => {
              commit((p) =>
                withTrack(p, track.id, (t) => ({
                  pads: t.pads.map((pad, n) =>
                    n === ui.pad ? { ...pad, sound: kit * 16 + i } : pad
                  ),
                }))
              );
            },
          })),
        ]),
      };
    }
    if (menu.kind === 'countin')
      return {
        label: W.countInSetting,
        items: [
          ...[0, 1, 2].map((n) => ({
            text: n === 0 ? W.off : barsWord(n),
            chosen: project.countIn === n,
            onPick: () => commit((p) => ({ ...p, countIn: n })),
          })),
          W.countInWhen,
          {
            text: W.countInRecording,
            hint: W.countInRecordingHint,
            chosen: !project.countAlways,
            onPick: () => commit((p) => ({ ...p, countAlways: false })),
          },
          {
            text: W.countInAlways,
            chosen: project.countAlways,
            onPick: () => commit((p) => ({ ...p, countAlways: true })),
          },
        ],
      };
    if (menu.kind === 'pieces')
      return {
        label: W.pads,
        items: [4, 8, 16].map((n) => ({
          text: String(n),
          data: true,
          chosen: chop.pieces === n,
          onPick: () => setChop((c) => ({ ...c, pieces: n, moved: null, chosen: 0 })),
        })),
      };
    if (menu.kind === 'key')
      return keyMenu(project.key, project.mode, (key, mode) => commit((p) => setKey(p, key, mode)));
    // More: the tools a small screen has no room for.
    const action = (text, onPick, off) => ({ text, plain: true, onPick, off });
    return {
      label: W.more,
      children: isBeat ? swingFader('sb-swing') : null,
      items: isBeat
        ? [
            W.steps,
            ...snapItems,
            action(W.tidyTiming, tidyNow, !canTidy),
            action(W.clear, clear, empty),
            action(
              fill(W.copyBar, 1, 2),
              () => commit((p) => copyBar(p, track.id, 0, 1)),
              variation.bars < 2
            ),
          ]
        : [
            {
              text: W.chords,
              off: !chordable(track),
              chosen: project.chords && chordable(track),
              onPick: () => commit((p) => ({ ...p, chords: !p.chords })),
            },
            W.length,
            ...lengthItems(),
            W.steps,
            ...snapItems,
            action(W.tidyTiming, tidyNow, !canTidy),
            action(W.clear, clear, empty),
          ],
    };
  };

  const noMidi = initial.noMidi ?? !midiAvailable();
  const notice =
    error || problem ? (
      <div role="alert" className="sb-notice sb-notice-trouble">
        <p>{error || problem}</p>
      </div>
    ) : noMidi && !isBeat ? (
      <div role="status" className="sb-notice sb-notice-quiet">
        <p>
          <span>{W.noMidi}</span> <span>{W.useChrome}</span>
        </p>
      </div>
    ) : null;

  const chopping = page === 'chop';
  return (
    <div className="sb" ref={root}>
      <div className="sb-frame" inert={menu || overlay ? '' : undefined}>
        <Header
          place="make"
          name={project.name}
          tempo={project.tempo}
          keyName={keyName}
          host={host}
          onTempo={setTempo}
          onTap={tap}
          onKeyMenu={openMenu('key')}
        />
        {notice}
        <main className="sb-main">
          {chopping ? (
            <ChopPage
              sample={sample}
              chop={chop}
              starts={starts}
              range={range}
              tempo={project.tempo}
              recording={Boolean(sampling)}
              lit={heard}
              actions={chopActions}
            />
          ) : (
            <div
              className={cx(
                'sb-make',
                isBeat ? (ui.hard ? 'is-hard' : empty ? 'is-empty' : 'is-pads') : 'is-notes'
              )}
            >
              {head}
              {isBeat ? (
                <BeatView
                  track={track}
                  ui={ui}
                  lit={lit}
                  now={now}
                  onUi={onUi}
                  onPress={playPad}
                  onStep={(pad, step) => {
                    onUi({ pad });
                    commit((p) => toggleStep(p, track.id, track.chosen, pad, step));
                  }}
                  onHardness={(pad, step, v) =>
                    commit(
                      (p) => setHardness(p, track.id, track.chosen, pad, step, v),
                      `hard-${pad}-${step}`
                    )
                  }
                  onPad={(pad, part) =>
                    commit(
                      (p) =>
                        withTrack(p, track.id, (t) => ({
                          pads: t.pads.map((x, i) => (i === pad ? { ...x, ...part } : x)),
                        })),
                      `pad-${pad}-${Object.keys(part)}`
                    )
                  }
                  onSwap={openMenu('swap')}
                  onVariation={(chosen) =>
                    commit((p) => withTrack(p, track.id, () => ({ chosen, chain: null })))
                  }
                  onCopyBar={(a, b) => commit((p) => copyBar(p, track.id, a, b))}
                  onBringBack={() =>
                    commit((p) =>
                      withTrack(p, track.id, (t) => ({
                        variations: t.variations.map((v, i) =>
                          i === t.chosen ? { bars: 2, cells: starterCells() } : v
                        ),
                      }))
                    )
                  }
                />
              ) : (
                <NotesView
                  project={project}
                  track={track}
                  keyName={keyName}
                  chosen={note}
                  onHear={noteDown}
                  onHearEnd={noteUp}
                  edit={{
                    choose: setNote,
                    start: () => commit((p) => addNotes(p, track.id, starterNotes(p, track.id))),
                    add: (n, at, length) => {
                      const made = spell(forTrack(project, track), n).map((m) => ({
                        note: m,
                        beat: at,
                        length: Math.min(length, track.bars * 4 - at),
                        velocity: 0.8,
                      }));
                      commit((p) => addNotes(p, track.id, made));
                      setNote(null);
                      noteDown(n);
                      setTimeout(() => noteUp(n), 200);
                    },
                    change: (i, part) =>
                      commit((p) => changeNote(p, track.id, i, part), `note-${i}`),
                    remove: (i) => {
                      commit((p) => removeNote(p, track.id, i));
                      setNote(null);
                    },
                  }}
                />
              )}
            </div>
          )}
        </main>
        <ActionBar
          transport={chopping ? 'listen' : recording ? 'recording' : 'full'}
          status={chopping ? W.ready : status}
          line={chopping ? W.chopKeeps : null}
          position={chopping ? '1.1' : position}
          playing={transport.playing}
          canUndo={initial.undo ?? canUndo}
          canRedo={initial.redo ?? canRedo}
          click={project.click}
          loop={project.loop}
          countIn={fill(
            W.countIn,
            project.countIn ? barsWord(project.countIn) : W.off.toLowerCase()
          )}
          onUndo={undoChange}
          onRedo={redoChange}
          onStart={chopping ? () => audio.current?.stop() : rewind}
          onPlay={chopping ? () => hear(range[0], range[1]) : play}
          onRecord={record}
          onClick={(click) => commit((p) => ({ ...p, click }))}
          onCountIn={openMenu('countin')}
          onLoop={(on) => commit((p) => ({ ...p, loop: on }))}
          next={
            chopping ? (
              <Button
                tone="next"
                className="sb-next"
                off={!sample || !starts.length}
                onClick={usePads}
              >
                {W.usePads}
              </Button>
            ) : null
          }
        />
        <TabStrip place="make" host={host} />
      </div>
      {menu && <Menu {...menuItems()} anchor={menu.anchor} onClose={() => setMenu(null)} />}
      {overlay}
    </div>
  );
}
