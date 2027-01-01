import { writeWav } from '../export/wav.js';
import { bothSing, vocalIndex } from './forecast.js';
import { useTap, clampTempo } from '../shell/tempo.js';
import { padPress } from './pad.js';
import { memo, useEffect, useState, useMemo, useRef } from 'react';
import { outputStatus, chooseOutput, saveBuffer } from './output.js';
import { Stage } from './stage.js';
import { droppedFiles, openSongs } from './importFiles.js';
import { identifyStems } from './identifyStems.js';
import { decode, demo, rate } from './sources.js';
import { blendGains, SIDES, STEMS, setProblems } from './setFormat.js';
import { deleteSet, read, savedSets } from './store.js';
import { recoverAll } from './take.js';
import { SavedSets } from './SavedSets.jsx';
import { openSet } from './project.js';

import { Header } from '../shell/Frame.jsx';
import { W } from '../shell/words.js';
import './stage.css';

const names = ['Vocals', 'Drums', 'Bass', 'Other'];
// The import has to be inside this choice: a build without splitting then holds none of its
// code. The beta must not (bundle-report.mjs checks).
const loadSplit =
  !import.meta.env.VITE_STUDIO_BETA && import.meta.env.VITE_LIVE_SPLIT === '1'
    ? () => import('./split.js')
    : null;
const canSplit = !!loadSplit;
const signed = (n) => (n > 0 ? '+' : '') + n;
const fills = ['vox', 'drm', 'bas', 'oth'];
const tint = (i) => ({ backgroundColor: 'var(--sd-block-' + fills[i] + ')' });
const Wave = memo(function Wave({ part }) {
  const heights = useMemo(() => {
    const a = part[0];
    return Array.from({ length: 32 }, (_, i) => {
      let peak = 0;
      for (
        let j = Math.floor((i * a.length) / 32);
        j < ((i + 1) * a.length) / 32;
        j += Math.max(1, Math.floor(a.length / 3200))
      )
        peak = Math.max(peak, Math.abs(a[j]));
      return Math.max(2, Math.min(100, Math.sqrt(peak) * 120));
    });
  }, [part]);
  return (
    <span className="lv-wave" aria-hidden>
      {heights.map((h, j) => (
        <i key={j} style={{ height: h + '%' }} />
      ))}
    </span>
  );
});
const decodeSong = ({ entries, slots, name }) =>
  decode(slots ? STEMS.map((k) => entries[slots[k]]) : entries, name);
function Import({ load, addSongs, run }) {
  const [files, setFiles] = useState([]);
  const [choice, choose] = useState([]);
  const pick = async (e) => {
    const list = Array.from(e.target.files);
    e.target.value = '';
    if (!list.length) return;
    const songs = await openSongs(list);
    // Some stems but not all four: only the person can say which file is which.
    const entries = songs.flatMap((s) => s.entries);
    const { slots } = identifyStems(entries.map((f) => f.name));
    const known = Object.values(slots).filter((i) => i !== null).length;
    if (entries.length >= 4 && known >= 2 && songs.every((s) => !s.slots)) {
      setFiles(entries);
      choose(STEMS.map((k) => slots[k]));
    } else if (songs.length === 1) await load(await decodeSong(songs[0]));
    else await addSongs(songs);
  };
  return (
    <div className="lv-import">
      <label>
        Files or ZIP
        <input type="file" multiple accept="audio/*,.zip" onChange={(e) => run(() => pick(e))} />
      </label>
      <label>
        Folder
        <input type="file" multiple webkitdirectory="" onChange={(e) => run(() => pick(e))} />
      </label>
      {files.length > 0 && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const entries = choice.map((i) => files[i]);
                const name =
                  entries[0].name
                    .replace(/[/\\][^/]+$/, '')
                    .replace(/[-_ .]*(vocals?|vox)?\.[^.]+$/i, '') || 'Song';
                await load(await decode(entries, name));
                setFiles([]);
              });
            }}
          >
            {names.map((n, j) => (
              <label key={n}>
                {n}
                <select
                  value={choice[j] ?? ''}
                  onChange={(e) =>
                    choose(
                      choice.map((v, k) =>
                        j === k ? (e.target.value === '' ? null : Number(e.target.value)) : v
                      )
                    )
                  }
                >
                  <option value="">Choose</option>
                  {files.map((f, i) => (
                    <option key={i} value={i}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button disabled={choice.includes(null) || new Set(choice).size !== 4}>
              Open stems
            </button>
          </form>
        </>
      )}
    </div>
  );
}
function Deck({ stage, i, refresh, run, toggle, pending, addSongs, splitting, split }) {
  const s = stage.sides[i],
    a = s.asset,
    meta = a?.meta;
  const [more, show] = useState(false),
    [change, replace] = useState(false);
  const length = meta ? Math.round((meta.seconds * rate * meta.bpm) / s.target) : 0;
  const pos = stage.position(s),
    beat = Math.floor(((pos / rate) * s.target - (meta?.map[0][1] || 0) * (meta?.bpm || 0)) / 60);
  const title = 'Song ' + (i + 1);
  const guess = !!meta?.key && meta.keySure === false;
  return (
    <section className="lv-deck">
      <div className="lv-row">
        {a && (
          <button
            className="lv-play"
            aria-label={(s.waiting ? 'Cancel ' : s.playing ? 'Pause ' : 'Play ') + title}
            onClick={() =>
              run(async () => {
                await stage.init();
                if (s.playing || s.waiting) await stage.stop(i);
                else await stage.enter(i, s.pos >= length ? undefined : s.pos);
              })
            }
          >
            {s.waiting ? '…' : s.playing ? 'Ⅱ' : '▶'}
          </button>
        )}
        <div className="lv-title">
          <small>{title}</small>
          <h2>{meta?.name || 'Bring in a song'}</h2>
        </div>
        {meta && (
          <strong>
            {+s.target.toFixed(1)} BPM ·{' '}
            <span title={guess ? 'A best guess. Check it in More.' : undefined}>
              {meta.key || 'Key unknown'}
              {guess && '?'}
            </span>{' '}
            {s.pitch !== 0 && '(' + signed(s.pitch) + ')'}
            <br />
            <small>
              {s.waiting
                ? 'Starts next bar'
                : 'Bar ' +
                  Math.max(1, Math.floor(beat / 4) + 1) +
                  ', beat ' +
                  (Math.max(0, beat % 4) + 1)}
            </small>
          </strong>
        )}
      </div>
      {a && (
        <div className="lv-row">
          <input
            aria-label={'Place in ' + title}
            type="range"
            min="0"
            max={length}
            value={Math.min(length, pos)}
            onChange={(e) => {
              stage.play(i, +e.target.value, undefined, 'jump');
              refresh();
            }}
          />
          <button
            onClick={() => {
              if (
                change ||
                !s.playing ||
                blendGains(stage.blend)[i] < 1e-6 ||
                window.confirm(title + ' is being heard. Change it anyway?')
              )
                replace(!change);
            }}
          >
            {change ? 'Keep it' : 'Change song'}
          </button>
          <button aria-pressed={more} onClick={() => show(!more)}>
            More
          </button>
        </div>
      )}
      {!a || change ? (
        <Import
          run={run}
          addSongs={addSongs}
          load={async (asset) => {
            for (let j = 0; j < 4; j++) delete pending[i * 4 + j];
            await stage.load(i, asset);
            replace(false);
            if (canSplit && asset.parts.length === 1) split(i);
          }}
        />
      ) : (
        <>
          {canSplit && a.parts.length === 1 && (
            <button disabled={splitting != null || !!stage.rec} onClick={() => split(i)}>
              {splitting == null
                ? 'Split into stems'
                : 'Splitting · ' + Math.round(splitting * 100) + '%'}
            </button>
          )}
          {more && (
            <div className="lv-fx">
              <label>
                Tempo{' '}
                <input
                  type="number"
                  min="40"
                  max="240"
                  disabled={!!stage.rec || s.playing || s.matched}
                  value={meta.bpm}
                  onChange={(e) => {
                    if (+e.target.value >= 20 && +e.target.value <= 400) {
                      meta.bpm = s.target = +e.target.value;
                      meta.map[1][1] = meta.map[0][1] + 60 / meta.bpm;
                      refresh();
                    }
                  }}
                />
              </label>
              <label>
                Key{' '}
                <input
                  key={meta.hash + meta.key}
                  disabled={!!stage.rec}
                  defaultValue={meta.key}
                  onBlur={(e) => {
                    if (e.target.value !== meta.key) meta.keySure = true;
                    meta.key = e.target.value;
                    refresh();
                  }}
                />
              </label>
              {meta.keyOther && !meta.keySure && (
                <button
                  disabled={!!stage.rec}
                  onClick={() => {
                    [meta.key, meta.keyOther] = [meta.keyOther, meta.key];
                    refresh();
                  }}
                >
                  Use {meta.keyOther} instead
                </button>
              )}
              <label>
                Key change
                <select
                  aria-label={title + ' key change'}
                  value={s.pitch}
                  disabled={!s.matched}
                  title={s.matched ? undefined : 'Match the songs first'}
                  onChange={(e) => {
                    const pitches = stage.sides.map((v) => v.pitch);
                    pitches[i] = +e.target.value;
                    run((tell) => stage.fit(stage.bpm, { pitches, onProgress: tell }));
                  }}
                >
                  {Array.from({ length: 13 }, (_, n) => 6 - n).map((n) => (
                    <option key={n} value={n}>
                      {n ? signed(n) : 'None'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Loop
                <select
                  aria-label={title + ' loop'}
                  value={s.loop?.bars || 0}
                  onChange={(e) => {
                    stage.loop(i, Number(e.target.value));
                    refresh();
                  }}
                >
                  {[0, 4, 8, 16].map((n) => (
                    <option key={n} value={n}>
                      {n ? n + ' bars' : 'Off'}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onClick={() => {
                  stage.mark(i);
                  refresh();
                }}
              >
                Start here
              </button>
              <button onClick={() => stage.play(i, stage.startFrame(s), undefined, 'jump')}>
                Go to start
              </button>
              <small>
                Starts at bar{' '}
                {Math.max(
                  1,
                  1 +
                    Math.floor(
                      ((stage.startFrame(s) / rate) * s.target - meta.map[0][1] * meta.bpm) / 240
                    )
                )}
              </small>
              {['Low', 'Mid', 'High'].map((band, j) => (
                <label key={band}>
                  {band} {s.tone[j]} dB
                  <input
                    type="range"
                    aria-label={title + ' ' + band}
                    min="-24"
                    max="6"
                    value={s.tone[j]}
                    onChange={(e) => {
                      stage.tone(i, j, +e.target.value);
                      refresh();
                    }}
                  />
                </label>
              ))}
              <label>
                Highs cut {Math.round(s.filter * 100)}%
                <input
                  aria-label={title + ' filter'}
                  type="range"
                  min="0"
                  max="100"
                  value={s.filter * 100}
                  onChange={(e) => {
                    stage.filter(i, e.target.value / 100);
                    refresh();
                  }}
                />
              </label>
              <button
                onClick={() => {
                  s.tone.forEach((db, j) => {
                    if (db) stage.tone(i, j, 0);
                  });
                  if (s.filter) stage.filter(i, 0);
                  refresh();
                }}
              >
                Reset tone
              </button>
            </div>
          )}
          {!meta.steady && <small>Check the tempo in More.</small>}
          <div className="lv-blocks">
            {a.parts.map(
              (p, j) =>
                p && (
                  <button
                    key={j}
                    aria-label={title + ' ' + (a.parts.length === 1 ? 'Whole song' : names[j])}
                    aria-pressed={!s.muted[j]}
                    disabled={a.parts.length === 1}
                    onPointerDown={(e) => padPress(e, () => toggle(i, j))}
                    onClick={(e) => padPress(e, () => toggle(i, j))}
                    style={s.muted[j] ? {} : tint(j)}
                  >
                    {a.parts.length === 1 ? 'Whole song' : names[j]}
                    <Wave part={p} />
                    {pending[i * 4 + j]
                      ? (s.muted[j] ? 'In' : 'Out') + ' on the next bar'
                      : s.muted[j]
                        ? 'Out'
                        : 'In'}
                  </button>
                )
            )}
          </div>
          <label className="lv-level">
            Level · {s.db} dB
            <input
              aria-label={'Level, song ' + (i + 1)}
              type="range"
              min="-60"
              max="6"
              value={s.db}
              onChange={(e) => {
                stage.level(i, +e.target.value);
                refresh();
              }}
            />
          </label>
        </>
      )}
    </section>
  );
}
function BufferChoice({ stage }) {
  const [frames, select] = useState(stage.bufferFrames);
  const [saved, remember] = useState(true);
  return (
    <label className="lv-buffer">
      Playback
      <select
        aria-label="Playback buffer"
        value={frames}
        onChange={(e) => {
          const value = Number(e.target.value);
          if (!stage.ready) stage.bufferFrames = value;
          const stored = saveBuffer(value);
          remember(stored);
          select(!stored && stage.ready ? stage.bufferFrames : value);
        }}
      >
        <option value="128">Fast controls</option>
        <option value="512">Extra buffering</option>
      </select>
      {!saved
        ? 'Settings unavailable'
        : frames !== stage.bufferFrames
          ? 'Applies next time you open Play'
          : null}
    </label>
  );
}
function OutputCheck({ stage, locked, run }) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    const timer = setInterval(() => setStatus(outputStatus(stage.ctx)), 1000);
    return () => clearInterval(timer);
  }, [stage]);
  if (!status) return null;
  const { ms, drops } = status;
  const canSwitch = navigator.mediaDevices?.selectAudioOutput && stage.ctx?.setSinkId;
  return (
    <span
      className="lv-output"
      title="Browser estimate including base latency. Dropouts are counted since the mixer opened."
    >
      {ms != null ? 'Estimated output ' + ms.toFixed(1) + ' ms' : 'Output delay unknown'}
      {drops != null && ' · ' + drops + (drops === 1 ? ' dropout' : ' dropouts')}
      {canSwitch ? (
        <button
          disabled={locked}
          onClick={() => run(() => chooseOutput(stage.ctx, navigator.mediaDevices))}
        >
          Choose output
        </button>
      ) : (
        ms >= 10 && ' · Try a wired interface in sound settings'
      )}
    </span>
  );
}
export default function Live({ host, overlay, auto = false, session, go }) {
  const [stage] = useState(() => new Stage());
  const [, tick] = useState(0),
    refresh = () => tick((v) => v + 1);
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [progress, advance] = useState(null),
    [splits, showSplits] = useState({}),
    [over, hover] = useState(false),
    [loud, clip] = useState(0);
  const [sets, list] = useState([]),
    [showSets, openSets] = useState(false),
    [note, tell] = useState(''),
    [bar, quantize] = useState(false);
  const tempo = (t) => {
    if (!busy && stage.sides.some((s) => s.asset))
      run((onProgress) => stage.fit(clampTempo(t), { onProgress }));
  };
  const tap = useTap(tempo);
  const pending = useRef({});
  const before = useRef([]); // what was out before a stem was taken out everywhere
  const queue = useRef(Promise.resolve());
  const splitting = useRef(new Set()); // the songs waiting to be split, or being split
  async function run(fn) {
    wait(true);
    fail('');
    try {
      await fn(advance);
    } catch (e) {
      fail(e.message || 'Could not open audio.');
    } finally {
      wait(false);
      advance(null);
      refresh();
    }
  }
  // One at a time: two songs being split together would each take more than twice as long.
  const split = (i) => {
    const deck = stage.sides[i],
      id = deck.asset.meta.hash,
      show = (value) => showSplits((v) => ({ ...v, [id]: value }));
    if (splitting.current.has(id)) return;
    splitting.current.add(id);
    show(0);
    queue.current = queue.current.then(async () => {
      const abort = new AbortController();
      stage.splitters.add(abort);
      try {
        if (stage.sides[i] !== deck || !stage.ready) return;
        const { split: separate } = await loadSplit();
        const made = await separate(deck.asset, stage.position(deck), abort.signal, show);
        if (stage.sides[i] === deck && !abort.signal.aborted && !stage.rec)
          await stage.promote(i, deck, made, abort.signal);
      } catch (e) {
        if (!abort.signal.aborted) fail(e.message || 'This song could not be split.');
      } finally {
        stage.splitters.delete(abort);
        splitting.current.delete(id);
        show(null);
        refresh();
      }
    });
  };
  const splitAll = () => {
    if (canSplit)
      stage.sides.forEach((s, i) => {
        if (s.asset?.parts.length === 1) split(i);
      });
  };
  /** Opens songs on the sides that are free, in order. The demo songs make room. */
  const addSongs = async (songs) => {
    const free = [...stage.sides.keys()].filter(
      (i) => !stage.sides[i].asset || (stage.sides[i].asset.demo && !stage.rec)
    );
    if (!free.length) throw Error('Three songs are open. Press Change song on the one to replace.');
    const taken = songs.slice(0, free.length);
    for (const [n, found] of taken.entries()) {
      advance(n / taken.length);
      const asset = await decodeSong(found);
      if (!stage.ready && stage.ctx) return; // left the screen meanwhile
      const i = free[n];
      for (let j = 0; j < 4; j++) delete pending.current[i * 4 + j];
      await stage.load(i, asset);
      refresh();
    }
    if (songs.length > taken.length)
      tell(
        'Three songs play at a time. Not opened: ' +
          songs
            .slice(taken.length)
            .map((s) => s.name)
            .join(', ')
      );
    splitAll();
  };
  const drop = (e) => {
    e.preventDefault();
    hover(false);
    const files = droppedFiles(e.dataTransfer); // read before the event is over
    if (!busy) run(async () => addSongs(await openSongs(await files)));
  };
  const launch = async () => {
    await stage.init();
    const songs = await demo();
    for (const song of songs) song.demo = true;
    await stage.load(0, songs[0]);
    await stage.load(1, songs[1]);
    const at = stage.frame() + 1024;
    await Promise.all([stage.play(0, 0, at), stage.play(1, 0, at)]);
  };
  useEffect(() => {
    let mounted = true;
    // Keep the scheduling poll separate from the playhead redraw rate.
    let lastPaint = 0;
    const timer = setInterval(() => {
      const now = stage.frame();
      let changed = stage.tick(now);
      const top = stage.peak();
      if (top > 1) clip((last) => Math.max(last, top));
      for (const id in pending.current) {
        const frame = pending.current[id];
        if (now + rate * 0.09 >= frame) {
          changed = true;
          delete pending.current[id];
          stage.toggle(Math.floor(id / 4), id % 4, frame);
        }
      }
      let running = false;
      stage.sides.forEach((s, i) => {
        if (!s.playing) return;
        running = true;
        if (stage.position(s, now) >= (s.asset.meta.seconds * rate * s.asset.meta.bpm) / s.target) {
          changed = true;
          stage.stop(i);
        }
      });
      if (changed || (running && now - lastPaint >= rate * 0.08)) {
        lastPaint = now;
        refresh();
      }
    }, 30);
    const left = new AbortController();
    const relist = () => savedSets().then((all) => mounted && list(all));
    relist()
      .then(() => recoverAll({ signal: left.signal }))
      .then(async (found) => {
        const kept = found.filter((r) => r?.project);
        if (kept.length) await relist();
        if (!mounted) return;
        if (kept.length) {
          if (!stage.project && !stage.rec) stage.project = kept.at(-1).project;
          tell('Your last recording was cut short. What you played is in Saved sets.');
        } else if (found.some((r) => r?.lost))
          tell('Your last recording stopped before its songs were saved, so it could not be kept.');
      })
      .catch((e) => mounted && fail(e.message));
    stage.onTrouble = () =>
      fail('This recording is not being saved as you play. This device may be out of room.');
    const warn = (e) => {
      if (stage.rec || stage.saving) e.preventDefault();
    };
    addEventListener('beforeunload', warn);
    // After a reload the browser gives no sound until something is pressed: the Play a song
    // button is left for that, not a wait that never ends.
    if (auto && globalThis.navigator?.userActivation?.hasBeenActive !== false)
      queueMicrotask(() => {
        if (mounted) run(launch);
      });
    return () => {
      mounted = false;
      left.abort();
      removeEventListener('beforeunload', warn);
      clearInterval(timer);
      stage.dispose();
    };
    // A mounted Play screen owns its context and its demo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [a, b] = stage.sides,
    loaded = stage.sides.filter((s) => s.asset),
    several = loaded.length > 1,
    any = loaded.length > 0,
    playing = stage.sides.some((s) => s.playing);
  const sung = stage.sides.map((s) => (s.parts?.length === 4 ? s.parts[0] : null));
  const one = useMemo(() => vocalIndex(sung[0], rate), [sung[0]]); // eslint-disable-line react-hooks/exhaustive-deps
  const two = useMemo(() => vocalIndex(sung[1], rate), [sung[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const three = useMemo(() => vocalIndex(sung[2], rate), [sung[2]]); // eslint-disable-line react-hooks/exhaustive-deps
  const singers = [one, two, three]
    .map((voice, i) => ({ voice, i, s: stage.sides[i] }))
    .filter(({ s, i }) => s.playing && !s.loop && !s.muted[0] && blendGains(stage.blend)[i] > 1e-6);
  const clashes = singers.flatMap((x, n) =>
    singers.slice(n + 1).flatMap((y) => {
      const bars = bothSing(
        x.voice,
        y.voice,
        stage.position(x.s),
        stage.position(y.s),
        rate,
        stage.bpm
      );
      return bars == null ? [] : [{ bars, who: `Songs ${x.i + 1} and ${y.i + 1}` }];
    })
  );
  const forecast = clashes.sort((x, y) => x.bars - y.bars)[0];
  const stems = stage.sides.filter((s) => s.asset?.parts.length === 4);
  const everywhere = (j) => {
    const now = stage.sides.map((s) => s.muted[j]);
    const out = stems.some((s) => !s.muted[j]);
    const next = out ? now.map(() => true) : before.current[j] || now.map(() => false);
    // Bringing a stem back always brings back at least one.
    const back = !out && stems.every((s) => next[stage.sides.indexOf(s)]);
    const states = back ? now.map(() => false) : next;
    if (out) before.current[j] = now;
    if (bar && playing) {
      stage.sides.forEach((s, i) => {
        if (stems.includes(s) && s.muted[j] !== states[i] && !pending.current[i * 4 + j])
          toggle(i, j);
      });
    } else stage.stemAll(j, states);
    refresh();
  };
  const toggle = (i, j) => {
    const id = i * 4 + j;
    if (bar && playing) {
      const frame = stage.frame(),
        span = (rate * 240) / stage.bpm;
      const lead = stage.sides[stage.lead()];
      const pos =
        stage.position(lead) -
        (lead.asset.meta.map[0][1] * rate * lead.asset.meta.bpm) / lead.target;
      if (pending.current[id]) delete pending.current[id];
      else pending.current[id] = Math.round(frame + span - (((pos % span) + span) % span));
    } else stage.toggle(i, j);
    refresh();
  };
  const toArrange = async () => {
    pending.current = {};
    stage.stopAll();
    await openSet(session, stage.project);
    go('/arrange');
  };
  const originalWav = async () => {
    const audio = await stage.bounce(stage.project);
    const bytes = writeWav(audio, rate, { bits: 32 });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    a.download = 'Songboard performance.wav';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  };
  const record = async () => {
    if (stage.rec) {
      pending.current = {};
      await stage.finish();
      list(await savedSets());
      splitAll(); // a song whose stems came while recording gets them now
    } else {
      tell('');
      await stage.record();
    }
  };
  // Every key that is known has been moved to the lead's.
  const keyed = several && stage.matches().every((n, i) => n == null || n === stage.sides[i].pitch);
  return (
    <div
      className="sb sb-app-root lv"
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        hover(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hover(false);
      }}
      onDrop={drop}
    >
      <Header
        host={{
          ...host,
          saved: false,
          onProject: undefined,
          onPlayMode: undefined,
          onArrange: stage.project && !stage.rec ? () => run(toArrange) : host.onArrange,
        }}
        mode={W.modePlay}
        name="Set"
        tempo={+stage.bpm.toFixed(1)}
        keyName={a.asset?.meta.key || '—'}
        onTempo={tempo}
        onTap={tap}
      />
      {error && <div role="alert">{error}</div>}
      {busy && (
        <div role="status">
          Preparing audio…{progress != null && ' ' + Math.round(progress * 100) + '%'}
        </div>
      )}
      {over && <div className="lv-drop">Drop up to three songs, or their stems</div>}
      {note && (
        <div className="lv-note">
          <p role="status">{note}</p>
          <button onClick={() => tell('')}>Dismiss</button>
        </div>
      )}
      {loud > 0 && (
        <div className="lv-note">
          <p role="status">Too loud: the speakers will crackle.</p>
          <button
            onClick={() => {
              const less = Math.ceil(20 * Math.log10(loud)) + 1;
              stage.masterLevel(Math.max(-60, stage.master - less));
              clip(0);
              refresh();
            }}
          >
            Turn it down
          </button>
          <button onClick={() => clip(0)}>Dismiss</button>
        </div>
      )}
      <>
        <div className="lv-check">
          <p>Drop in up to three songs. Tap a stem to take it out or bring it back.</p>
          <BufferChoice stage={stage} />
          <OutputCheck stage={stage} locked={!!(playing || busy || stage.rec)} run={run} />
        </div>
        <div className={'lv-grid' + (stage.sides[SIDES - 1].asset ? '' : ' lv-spare')}>
          {stage.sides.map((_, i) => (
            <Deck
              key={i}
              {...{ stage, i, refresh, run, toggle, addSongs, split }}
              splitting={splits[stage.sides[i].asset?.meta.hash]}
              pending={pending.current}
            />
          ))}
          <aside>
            {!any && (
              <button onClick={() => run(launch)} disabled={busy}>
                Play a song
              </button>
            )}
            <button
              className="lv-match"
              disabled={!several || busy}
              aria-pressed={several && stage.lined && keyed}
              title={'Tempo, bars and key go to song ' + (stage.lead() + 1)}
              onClick={() => run((onProgress) => stage.matchAll(onProgress))}
            >
              {several && stage.lined && keyed ? 'Songs matched' : 'Match songs'}
            </button>
            <div className="lv-pair">
              <button
                disabled={!several || busy}
                aria-pressed={several && stage.lined}
                onClick={() => {
                  const { target, times } = stage.sides[stage.lead()];
                  run((onProgress) => stage.fit(target / times, { onProgress }));
                }}
              >
                Tempo only
              </button>
              <button
                disabled={busy || loaded.every((s) => !s.pitch)}
                onClick={() =>
                  run((onProgress) =>
                    stage.fit(stage.bpm, { pitches: stage.sides.map(() => 0), onProgress })
                  )
                }
              >
                Own keys
              </button>
            </div>
            {forecast && (
              <strong className="lv-forecast" role="status">
                {forecast.who} both sing in {forecast.bars} {forecast.bars === 1 ? 'bar' : 'bars'}
              </strong>
            )}
            {stems.length > 0 && (
              <>
                <strong>In every song</strong>
                <div className="lv-pair" role="group" aria-label="In every song">
                  {names.map((name, j) => {
                    const heard = stems.some((s) => !s.muted[j]);
                    return (
                      <button
                        key={name}
                        aria-label={name + (heard ? ' out' : ' back') + ' in every song'}
                        style={heard ? tint(j) : {}}
                        onPointerDown={(e) => padPress(e, () => everywhere(j))}
                        onClick={(e) => padPress(e, () => everywhere(j))}
                      >
                        {name} {heard ? 'out' : 'back'}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            {stems.length > 1 && (
              <label className="lv-drum-choice">
                Drum timing
                <select
                  disabled={busy}
                  value={stage.tight}
                  onChange={(e) => {
                    const tight = e.target.value;
                    if (stage.lined)
                      run((onProgress) => stage.fit(stage.bpm, { tight, onProgress }));
                    else {
                      stage.tight = tight;
                      refresh();
                    }
                  }}
                >
                  <option value="light">Light correction</option>
                  <option value="firm">Tight drums</option>
                  <option value="off">Original groove</option>
                </select>
              </label>
            )}
            <strong>Changes land</strong>
            <div className="lv-pair">
              <button
                aria-pressed={!bar}
                onClick={() => {
                  quantize(false);
                  pending.current = {};
                }}
              >
                Now
              </button>
              <button aria-pressed={bar} onClick={() => quantize(true)}>
                On the next bar
              </button>
            </div>
            <button
              disabled={a.parts?.length !== 4 || b.parts?.length !== 4}
              onClick={() => {
                if (a.muted[2] === b.muted[2]) toggle(stage.blend > 0.5 ? 1 : 0, 2);
                else {
                  toggle(0, 2);
                  toggle(1, 2);
                }
              }}
            >
              Swap bass
            </button>
            {stage.project && !stage.rec && (
              <>
                <button disabled={busy} onClick={() => run(toArrange)}>
                  Open it in Arrange
                </button>
                <button
                  disabled={busy}
                  onClick={() => run(originalWav)}
                  title="Original performance, 32-bit float, before Arrange edits"
                >
                  Save original WAV
                </button>
              </>
            )}
          </aside>
        </div>
        <div className="lv-levels">
          <label>
            Blend · Song 1 {Math.round(100 - stage.blend * 100)}%, song 2{' '}
            {Math.round(stage.blend * 100)}%
            <input
              type="range"
              min="0"
              max="100"
              value={stage.blend * 100}
              disabled={!a.asset && !b.asset}
              onChange={(e) => {
                stage.fade(e.target.value / 100);
                refresh();
              }}
            />
          </label>
        </div>
        <footer className="lv-row">
          <strong>{stage.rec ? 'Recording' : playing ? 'Playing' : 'Ready'}</strong>
          <button
            disabled={!stage.history.length}
            onClick={() => {
              stage.revise(false);
              refresh();
            }}
          >
            Undo
          </button>
          <button
            disabled={!stage.future.length}
            onClick={() => {
              stage.revise(true);
              refresh();
            }}
          >
            Redo
          </button>
          <label>
            Master level · {stage.master} dB
            <input
              aria-label="Master level"
              type="range"
              min="-60"
              max="6"
              value={stage.master}
              disabled={!any}
              onChange={(e) => {
                stage.masterLevel(+e.target.value);
                refresh();
              }}
            />
          </label>
          {sets.length > 0 && (
            <button disabled={!!stage.rec || busy} onClick={() => openSets(true)}>
              Saved sets ({sets.length})
            </button>
          )}
          <button
            disabled={!any || busy}
            onClick={() => {
              const frame = stage.frame() + 512;
              if (playing) pending.current = {};
              stage.sides.forEach((s, i) => {
                if (s.asset) {
                  if (playing) stage.stop(i);
                  else stage.play(i, undefined, frame);
                }
              });
            }}
          >
            {playing ? 'Stop' : several ? 'Play all' : 'Play'}
          </button>
          <button className="lv-record" disabled={!any || busy} onClick={() => run(record)}>
            {stage.rec ? 'Stop recording' : '● Record'}
          </button>
        </footer>
      </>
      {showSets && (
        <SavedSets
          sets={sets}
          onClose={() => openSets(false)}
          onOpen={(made) => {
            openSets(false);
            run(async () => {
              const p = await read(made);
              if (!p || setProblems(p.set).length) throw Error('Cannot open this set.');
              stage.project = p;
              await toArrange();
            });
          }}
          onDelete={async (made) => {
            await deleteSet(made);
            if (stage.project?.set.made === made) stage.project = null;
            list(await savedSets());
          }}
        />
      )}
      {overlay}
    </div>
  );
}
