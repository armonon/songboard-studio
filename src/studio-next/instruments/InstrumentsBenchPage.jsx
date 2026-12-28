import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CMD,
  KEY_NAMES,
  KIT_NAMES,
  LIMITS,
  P,
  PAD,
  PAD_KEYS,
  PAD_NAMES,
  PRESET_NAMES,
  SCALES,
  STYLE_NAMES,
  TYPE,
  command,
} from './instrumentProtocol.js';
import {
  STEPS_PER_BAR,
  beatCommands,
  chainCommands,
  emptyGrid,
  keyCommands,
  noteRows,
  notesCommands,
  styleGrid,
} from './benchModel.js';
import { createInstrumentHost, loadInstrumentModule } from './instrumentHost.js';
import { createInstrument, findSlices, render, slicesToPads } from './instrumentRuntime.js';
import { scenes, testSample } from './instrumentScenes.js';
import { midiAvailable, openMidi } from './midiInput.js';
import { starterBass, starterChords } from './starterNotes.js';
import '../../studio-dsp/bench.css';

// The instrument bench: pads and steps, a bass line, keys and chords, and chopping your own
// audio, on the web DAW's instruments. A developer page, not the Make screen. Not linked from
// any menu.
const PATTERNS = ['A', 'B', 'C', 'D'];
const BARS = 2;
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = (note) => `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
const PLAY_ROWS = { bass: 36, keys: 60 };

export default function InstrumentsBenchPage() {
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('');
  const [state, setState] = useState({ playing: false, step: -1, beat: 0, voices: 0, peak: 0 });
  const [bpm, setBpm] = useState(92);
  const [swing, setSwing] = useState(0);
  const [kit, setKit] = useState(0);
  const [key, setKey] = useState(9);
  const [scale, setScale] = useState(1);
  const [lock, setLock] = useState(true);
  const [chord, setChord] = useState(1);
  const [bassPreset, setBassPreset] = useState(0);
  const [keysPreset, setKeysPreset] = useState(3);
  const [pattern, setPattern] = useState(0);
  const [grids, setGrids] = useState(() => [
    styleGrid(1, BARS),
    emptyGrid(),
    emptyGrid(),
    emptyGrid(),
  ]);
  const [chain, setChain] = useState([0]);
  const [bar, setBar] = useState(0);
  const [hard, setHard] = useState(0.9);
  const [chance, setChance] = useState(1);
  const [bass, setBass] = useState([]);
  const [keys, setKeys] = useState([]);
  const [target, setTarget] = useState('beat');
  const [chop, setChop] = useState(null);
  const [cost, setCost] = useState('');
  const [midi, setMidi] = useState('');
  const host = useRef(null);
  const audio = useRef(null);
  const library = useRef(null);
  const midiPorts = useRef(null);
  const model = useRef({});
  model.current = {
    bpm,
    swing,
    kit,
    key,
    scale,
    lock,
    chord,
    bassPreset,
    keysPreset,
    grids,
    chain,
    bass,
    keys,
    target,
  };

  useEffect(
    () => () => {
      midiPorts.current?.close();
      audio.current?.close().catch(() => {});
    },
    []
  );

  // Tells freshly started instruments everything the page holds.
  const restate = (h) => {
    const m = model.current;
    h.transport({ bpm: m.bpm, loop: [0, 16] });
    h.send(
      'beat',
      command(CMD.KIT, m.kit),
      command(CMD.PARAM, P.SWING, 0, m.swing),
      ...m.grids.flatMap((grid, p) => beatCommands(grid, BARS, p)),
      ...chainCommands(m.chain)
    );
    for (const [name, preset, notes] of [
      ['bass', m.bassPreset, m.bass],
      ['keys', m.keysPreset, m.keys],
    ])
      h.send(
        name,
        command(CMD.PRESET, preset),
        ...keyCommands(m.key, m.scale),
        command(CMD.PARAM, P.SCALE_LOCK, 0, m.lock ? 1 : 0),
        ...notesCommands(notes, 16)
      );
    h.send('keys', command(CMD.PARAM, P.CHORD, 0, m.chord));
  };

  const open = useCallback(async () => {
    if (host.current) return host.current;
    library.current ??= await loadInstrumentModule();
    audio.current ??= new AudioContext({ latencyHint: 'interactive' });
    const h = await createInstrumentHost(audio.current, library.current, (next) => {
      if (next.type === 'error') setMessage(next.message);
      else setState(next);
    });
    await audio.current.resume();
    host.current = h;
    restate(h);
    setReady(true);
    return h;
    // restate reads the present state through a ref.
  }, []);

  const act = async (work) => {
    try {
      setMessage('');
      await work(await open());
    } catch (error) {
      setMessage(String(error?.message || error));
    }
  };

  const noteOn = useCallback(
    (to, note, velocity = 0.9) =>
      act((h) => h.send(to, command(CMD.NOTE_ON, note, 0, -1, 0, velocity))),
    // act only uses refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const noteOff = useCallback((to, note) => {
    host.current?.send(to, command(CMD.NOTE_OFF, note, 0, -1));
  }, []);

  // Computer keys: the pads, or a row of notes for bass and keys.
  useEffect(() => {
    const held = new Map();
    const noteFor = (event) => {
      const index = PAD_KEYS.indexOf(event.key.toUpperCase());
      if (index < 0) return null;
      const to = model.current.target;
      if (to === 'beat') return { to, note: LIMITS.padNote + index };
      const { steps } = SCALES[model.current.scale];
      const note =
        PLAY_ROWS[to] +
        model.current.key +
        12 * Math.floor(index / steps.length) +
        steps[index % steps.length];
      return { to, note };
    };
    const down = (event) => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return;
      const hit = noteFor(event);
      if (!hit) return;
      held.set(event.code, hit);
      noteOn(hit.to, hit.note);
    };
    const up = (event) => {
      const hit = held.get(event.code);
      if (!hit) return;
      held.delete(event.code);
      noteOff(hit.to, hit.note);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [noteOn, noteOff]);

  // Holding a button holds the note, with a mouse, a finger or the keyboard.
  const holds = (to, note) => ({
    onPointerDown: () => noteOn(to, note),
    onPointerUp: () => noteOff(to, note),
    onPointerLeave: (event) => event.buttons && noteOff(to, note),
    onKeyDown: (event) => {
      if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        noteOn(to, note);
      }
    },
    onKeyUp: (event) => (event.key === 'Enter' || event.key === ' ') && noteOff(to, note),
  });

  const connectMidi = async () => {
    try {
      midiPorts.current?.close();
      midiPorts.current = await openMidi(({ on, note, velocity }) =>
        on ? noteOn(model.current.target, note, velocity) : noteOff(model.current.target, note)
      );
      const names = midiPorts.current.names();
      setMidi(names.length ? `Listening to ${names.join(', ')}.` : 'No MIDI device is plugged in.');
    } catch (error) {
      setMidi(String(error?.message || error));
    }
  };

  const setGrid = (next, p = pattern) => {
    setGrids((all) => all.map((grid, i) => (i === p ? next : grid)));
    host.current?.send('beat', ...beatCommands(next, BARS, p));
  };
  const toggleStep = (pad, step) =>
    act(() => {
      const next = grids[pattern].map((row) => row.slice());
      next[pad][step] = next[pad][step] ? null : { velocity: hard, chance };
      setGrid(next);
    });

  const setNotes = (name, notes) => {
    (name === 'bass' ? setBass : setKeys)(notes);
    host.current?.send(name, ...notesCommands(notes, 16));
  };
  const toggleNote = (name, notes, note, beat, length) =>
    act(() => {
      const at = notes.findIndex((n) => n.note === note && n.beat === beat);
      setNotes(
        name,
        at >= 0
          ? notes.filter((_, i) => i !== at)
          : [...notes, { note, beat, length, velocity: 0.8 }]
      );
    });

  const change = (setter, value, send) => {
    setter(value);
    if (host.current) send(host.current, value);
  };

  // Chop: your own audio, or generated test audio. Slices are found on the page, not on the
  // audio thread, then the 16 pads play them.
  const chopAudio = async (channels, rate, name) =>
    act((h) => {
      const mono =
        channels.length > 1 ? channels[0].map((v, i) => (v + channels[1][i]) / 2) : channels[0];
      const markers = findSlices(library.current.x, mono, rate, 0.6);
      const pads = slicesToPads(markers);
      h.sample(
        0,
        rate,
        channels,
        pads.map(({ start, end }, pad) => command(CMD.PAD_SAMPLE, pad, 0, start, end))
      );
      setChop(`${name}: ${markers.length} slices, the first ${pads.length} on the pads.`);
    });
  const chopFile = async (file) => {
    if (!file) return;
    try {
      await open();
      const buffer = await audio.current.decodeAudioData(await file.arrayBuffer());
      const seconds = Math.min(buffer.duration, 120);
      const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) =>
        buffer.getChannelData(i).slice(0, Math.round(seconds * buffer.sampleRate))
      );
      await chopAudio(channels, buffer.sampleRate, file.name);
    } catch (error) {
      setMessage(`That file could not be read as audio. ${error?.message || ''}`);
    }
  };

  // One block of a full kit plus 16 synth voices, timed on this page's thread.
  const measure = async () => {
    try {
      library.current ??= await loadInstrumentModule();
      const { x } = library.current;
      const figures = [];
      for (const scene of scenes(4).filter((s, i) => i === 0 || i === 8)) {
        const inst = createInstrument(x, scene.type, 48000);
        for (const { slot, rate, data } of scene.sources) {
          const at = x.sat_inst_source_alloc(inst, slot, 1, data.length, rate);
          new Float32Array(x.memory.buffer, at, data.length).set(data);
          x.sat_inst_command(inst, CMD.SOURCE_VALID, slot, 0, data.length, 0, 0);
        }
        const before = performance.now();
        const out = render(x, inst, scene.commands, scene.frames);
        const perBlock = ((performance.now() - before) * 1000) / (scene.frames / 128);
        let peak = 0;
        for (const v of out.left) peak = Math.max(peak, Math.abs(v));
        figures.push(`${scene.name}: ${perBlock.toFixed(1)} µs a block, peak ${peak.toFixed(3)}`);
        x.sat_inst_destroy(inst);
      }
      const pads = createInstrument(x, TYPE.pads, 48000);
      const synth = createInstrument(x, TYPE.synth, 48000);
      const sample = testSample(48000, 30);
      const at = x.sat_inst_source_alloc(pads, 0, 1, sample.length, 48000);
      new Float32Array(x.memory.buffer, at, sample.length).set(sample);
      x.sat_inst_command(pads, CMD.SOURCE_VALID, 0, 0, sample.length, 0, 0);
      x.sat_inst_command(synth, CMD.PRESET, 5, 0, 0, 0, 0);
      x.sat_inst_command(synth, CMD.PARAM, P.AMP_S, 0, 1, 0, 0);
      for (let i = 0; i < 16; i += 1) {
        x.sat_inst_command(pads, CMD.PAD_SAMPLE, i, 0, 0, 0, 0);
        x.sat_inst_command(pads, CMD.PAD_PARAM, i, PAD.PITCH, 0.37, 0, 0);
        x.sat_inst_command(pads, CMD.NOTE_ON, 36 + i, 0, -1, 0, 0.5);
        x.sat_inst_command(synth, CMD.NOTE_ON, 36 + i * 3, 0, -1, 0, 0.5);
      }
      const l = x.sat_inst_buffer_create(128);
      const r = x.sat_inst_buffer_create(128);
      const runs = [];
      for (let run = 0, position = 0; run < 400; run += 1) {
        const before = performance.now();
        for (let b = 0; b < 16; b += 1, position += 128) {
          x.sat_inst_process(pads, l, r, 128, position, 1);
          x.sat_inst_process(synth, l, r, 128, position, 1);
        }
        runs.push(((performance.now() - before) * 1000) / 16);
      }
      runs.sort((a, b) => a - b);
      figures.push(
        `16 pad sounds + 16 synth voices: p50 ${runs[200].toFixed(1)} µs, p95 ${runs[380].toFixed(1)} µs, ` +
          `max ${runs[399].toFixed(1)} µs a block of 2666.7 µs, ${x.sat_inst_get(pads, 3) + x.sat_inst_get(synth, 3)} voices`
      );
      x.sat_inst_destroy(pads);
      x.sat_inst_destroy(synth);
      x.sat_inst_buffer_destroy(l);
      x.sat_inst_buffer_destroy(r);
      setCost(figures.join('\n'));
    } catch (error) {
      setCost(String(error?.message || error));
    }
  };

  const grid = grids[pattern];
  const playStep = state.playing && state.pattern === pattern ? state.step : -1;
  const beatsIn = state.playing ? state.beat : -1;

  const noteGrid = (name, notes, base, stepBeats, length) => (
    <div className="sat-bench-grid">
      {noteRows(key, scale, base, SCALES).map((note) => (
        <div key={note} className="sat-bench-lane">
          <span>{noteName(note)}</span>
          {Array.from({ length: Math.round(4 / stepBeats) }, (_, i) => {
            const beat = bar * 4 + i * stepBeats;
            const exact = notes.find(
              (n) => n.note === note && n.beat >= beat && n.beat < beat + stepBeats
            );
            const on = Boolean(exact);
            return (
              <button
                key={i}
                type="button"
                className={on ? 'on' : undefined}
                aria-pressed={on}
                aria-label={`${name} ${noteName(note)}, beat ${beat + 1}`}
                onClick={() => toggleNote(name, notes, note, exact ? exact.beat : beat, length)}
              />
            );
          })}
        </div>
      ))}
    </div>
  );

  return (
    <main className="sat-bench">
      <h1>Instrument bench</h1>
      <p className="sat-bench-note">
        Beat, bass and keys on the new engine&apos;s instruments. Every sound is made here; no
        samples are bundled. Turn your speaker down first. Computer keys {PAD_KEYS} play the chosen
        part.
      </p>
      {message ? (
        <p className="sat-bench-warn" role="alert">
          {message}
        </p>
      ) : null}
      <p>
        <button
          type="button"
          className="sat-bench-main"
          onClick={() =>
            act((h) =>
              h.transport({ playing: !state.playing, ...(state.playing ? { rewind: true } : {}) })
            )
          }
        >
          {state.playing ? 'Stop' : 'Play'}
        </button>{' '}
        <label>
          Tempo{' '}
          <input
            type="number"
            min="40"
            max="240"
            value={bpm}
            onChange={(e) =>
              change(
                setBpm,
                Number(e.target.value),
                (h, v) => v >= 40 && v <= 240 && h.transport({ bpm: v })
              )
            }
          />{' '}
          BPM
        </label>{' '}
        <label>
          Key{' '}
          <select
            value={key}
            onChange={(e) =>
              change(setKey, Number(e.target.value), (h, v) =>
                h.send('all', command(CMD.PARAM, P.KEY, 0, v))
              )
            }
          >
            {KEY_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <select
          aria-label="Scale"
          value={scale}
          onChange={(e) =>
            change(setScale, Number(e.target.value), (h, v) =>
              h.send('all', command(CMD.PARAM, P.SCALE, 0, v))
            )
          }
        >
          {SCALES.map(({ name }, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>{' '}
        <label>
          <input
            type="checkbox"
            checked={lock}
            onChange={(e) =>
              change(setLock, e.target.checked, (h, v) =>
                h.send('all', command(CMD.PARAM, P.SCALE_LOCK, 0, v ? 1 : 0))
              )
            }
          />{' '}
          Scale lock
        </label>
      </p>
      <p>
        Bar {state.playing ? Math.floor(beatsIn / 4) + 1 : 1} of 4 ·{' '}
        {ready ? `${state.voices} sounds` : 'not started'}
        {' · '}
        <label>
          Play with keys and MIDI:{' '}
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="beat">Beat</option>
            <option value="bass">Bass</option>
            <option value="keys">Keys</option>
          </select>
        </label>{' '}
        <button type="button" onClick={connectMidi} disabled={!midiAvailable()}>
          Connect a MIDI keyboard
        </button>{' '}
        {midi}
      </p>

      <h2>Beat</h2>
      <p>
        <label>
          Kit{' '}
          <select
            value={kit}
            onChange={(e) =>
              change(setKit, Number(e.target.value), (h, v) => h.send('beat', command(CMD.KIT, v)))
            }
          >
            {KIT_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Swing{' '}
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={swing}
            onChange={(e) =>
              change(setSwing, Number(e.target.value), (h, v) =>
                h.send('beat', command(CMD.PARAM, P.SWING, 0, v))
              )
            }
          />{' '}
          {Math.round(swing * 100)}%
        </label>
      </p>
      <p>
        <label>
          Start from{' '}
          <select
            value=""
            onChange={(e) =>
              e.target.value && act(() => setGrid(styleGrid(Number(e.target.value), BARS)))
            }
          >
            <option value="">a style…</option>
            {STYLE_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <button type="button" onClick={() => act(() => setGrid(emptyGrid()))}>
          Clear
        </button>
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
        {[3, 2, 1, 0].flatMap((row) =>
          [0, 1, 2, 3].map((col) => {
            const pad = row * 4 + col;
            return (
              <button
                key={pad}
                type="button"
                style={{ height: 56 }}
                {...holds('beat', LIMITS.padNote + pad)}
              >
                {PAD_NAMES[pad]} <small>{PAD_KEYS[pad]}</small>
              </button>
            );
          })
        )}
      </div>
      <p>
        {PATTERNS.map((name, i) => (
          <button
            key={name}
            type="button"
            aria-pressed={pattern === i}
            onClick={() => setPattern(i)}
          >
            {pattern === i ? `● ${name}` : name}
          </button>
        ))}{' '}
        {[0, 1].map((i) => (
          <button key={i} type="button" aria-pressed={bar === i} onClick={() => setBar(i)}>
            {bar === i ? '● ' : ''}Bar {i + 1}
          </button>
        ))}{' '}
        <label>
          Order{' '}
          <select
            value={chain.join('')}
            onChange={(e) =>
              change(setChain, [...e.target.value].map(Number), (h, v) =>
                h.send('beat', ...chainCommands(v))
              )
            }
          >
            <option value="0">A</option>
            <option value="01">A B</option>
            <option value="0001">A A A B</option>
            <option value="0123">A B C D</option>
          </select>
        </label>
      </p>
      <p>
        New steps: how hard{' '}
        <input
          type="range"
          min="0.1"
          max="1"
          step="0.05"
          value={hard}
          aria-label="How hard"
          onChange={(e) => setHard(Number(e.target.value))}
        />{' '}
        {Math.round(hard * 100)}%, plays{' '}
        <input
          type="range"
          min="0.05"
          max="1"
          step="0.05"
          value={chance}
          aria-label="Chance"
          onChange={(e) => setChance(Number(e.target.value))}
        />{' '}
        {Math.round(chance * 100)}% of the time
      </p>
      <div className="sat-bench-grid">
        {PAD_NAMES.map((name, pad) => (
          <div key={name} className="sat-bench-lane">
            <span>{name}</span>
            {Array.from({ length: STEPS_PER_BAR }, (_, i) => {
              const step = bar * STEPS_PER_BAR + i;
              const cell = grid[pad][step];
              return (
                <button
                  key={i}
                  type="button"
                  className={cell ? 'on' : undefined}
                  style={{
                    opacity: cell ? 0.35 + 0.65 * cell.velocity : 1,
                    outline: playStep === step ? '3px solid #111' : undefined,
                  }}
                  aria-pressed={Boolean(cell)}
                  aria-label={`${name}, step ${step + 1}`}
                  onClick={() => toggleStep(pad, step)}
                />
              );
            })}
          </div>
        ))}
      </div>

      <h2>Bass</h2>
      <p>
        <label>
          Sound{' '}
          <select
            value={bassPreset}
            onChange={(e) =>
              change(setBassPreset, Number(e.target.value), (h, v) =>
                h.send('bass', command(CMD.PRESET, v))
              )
            }
          >
            {PRESET_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <button type="button" onClick={() => act(() => setNotes('bass', starterBass(key, scale)))}>
          Start a bass line
        </button>{' '}
        <button type="button" onClick={() => act(() => setNotes('bass', []))}>
          Clear
        </button>
      </p>
      {noteGrid('bass', bass, 36, 0.25, 0.25)}

      <h2>Keys</h2>
      <p>
        <label>
          Sound{' '}
          <select
            value={keysPreset}
            onChange={(e) =>
              change(setKeysPreset, Number(e.target.value), (h, v) =>
                h.send('keys', command(CMD.PRESET, v))
              )
            }
          >
            {PRESET_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          One note plays{' '}
          <select
            value={chord}
            onChange={(e) =>
              change(setChord, Number(e.target.value), (h, v) =>
                h.send('keys', command(CMD.PARAM, P.CHORD, 0, v))
              )
            }
          >
            <option value={0}>one note</option>
            <option value={1}>a chord</option>
            <option value={2}>a seventh chord</option>
            <option value={3}>the note and its fifth</option>
          </select>
        </label>{' '}
        <button
          type="button"
          onClick={() => act(() => setNotes('keys', starterChords(key, scale)))}
        >
          Start chords
        </button>{' '}
        <button type="button" onClick={() => act(() => setNotes('keys', []))}>
          Clear
        </button>
      </p>
      {noteGrid('keys', keys, 48, 1, 0.95)}

      <h2>Chop a sample</h2>
      <p>
        <label>
          Your own audio (stays on this device){' '}
          <input type="file" accept="audio/*" onChange={(e) => chopFile(e.target.files?.[0])} />
        </label>{' '}
        <button
          type="button"
          onClick={() => chopAudio([testSample(44100, 4)], 44100, 'Test sound')}
        >
          Use a test sound
        </button>{' '}
        <button type="button" onClick={() => act((h) => h.send('beat', command(CMD.KIT, kit)))}>
          Put the kit back
        </button>
      </p>
      {chop ? <p role="status">{chop}</p> : null}

      <h2>Cost on this machine</h2>
      <p>
        <button type="button" onClick={measure}>
          Time the blocks
        </button>
      </p>
      {cost ? <pre style={{ whiteSpace: 'pre-wrap' }}>{cost}</pre> : null}
    </main>
  );
}
