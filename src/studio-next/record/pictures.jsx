// The approved pictures' states, drawn with the screen's own parts and the design lock's
// made-up data (every control given something to do, as the pictures have them), and the
// screen itself over a scripted recorder (`real_*`), which shows what is outlined today.
import { useRef, useState } from 'react';
import { devices, manyTakes, project, takes, tracks, wave } from '../mock/data.js';
import { ActionBar, Header, TabStrip } from '../shell/Frame.jsx';
import { newDocument } from '../shell/document.js';
import { Button, Menu, useMoreMarks } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';
import { RecordScreen } from './RecordScreen.jsx';
import { RecordView } from './RecordView.jsx';
import { TimingView, timingBar } from './TimingView.jsx';
import { fakeRecorder, fakeSound } from './fakeRecorder.js';
import { countInMenu, soundMenu, trackKindMenu, trackMenu } from './menus.js';
import { addTake, newTrack, pickPart } from './takes.js';

const noop = () => {};
/** Every handler there is. */
const all = new Proxy({}, { get: () => noop });
const host = {
  saved: true,
  onRecordPlace: noop,
  onMakePlace: noop,
  onMix: noop,
  onProject: noop,
  onLibrary: noop,
  onSettings: noop,
  onPlayMode: noop,
  onArrange: noop,
  onMore: noop,
};
const header = (keyName) => ({
  host,
  name: project.name,
  tempo: project.tempo,
  keyName,
  onTempo: noop,
  onTap: noop,
  onKeyMenu: noop,
});

const lead = tracks.find((t) => t.id === 'vocal');

function view(state, { listening = 'speakers', firstTake = false, notice } = {}) {
  const guitar = state === 'guitar';
  const chosen = guitar ? 'guitar' : 'vocal';
  const track = tracks.find((t) => t.id === chosen);
  const loading = state === 'loading';
  const fold = { takes: 'takes', manytakes: 'takes', guitar: 'tuner' }[state] || null;
  const keyName = firstTake && state !== 'aftertake' ? null : project.key;
  const hear = listening === 'quick';
  const empty = firstTake || loading;
  const rows = (firstTake ? tracks.filter((t) => t.id === chosen) : tracks).map((t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    stem: t.stem,
    mute: false,
    solo: false,
    blocks: (empty ? (state === 'aftertake' ? [{ from: 1, to: 5, seed: 13 }] : []) : t.blocks).map(
      (b) => ({
        ...b,
        missing: notice === 'missing' && t.id === 'guitar',
        wave: wave(b.seed, (b.to - b.from) * 10, b.quiet),
      })
    ),
  }));
  const set = state === 'manytakes' ? manyTakes : takes;
  const recording = state === 'recording' || state === 'tooloud';
  return {
    panel: state,
    fold,
    bars: project.bars,
    tracks: rows,
    chosenId: chosen,
    showOne: firstTake,
    track: {
      name: track.name,
      kind: track.kind,
      voice: !guitar,
      sound: track.sound,
      stem: track.stem,
    },
    opening: { name: project.name, done: 4, of: 9 },
    recordingTo: recording ? [5, 7.3] : null,
    recordingWave: wave(91, 23),
    playhead:
      { counting: 5, recording: 7.3, tooloud: 7.3, takes: 9.5, manytakes: 9.5 }[state] ||
      (loading ? null : 1),
    range: fold === 'takes' ? [5, 12] : null,
    level: { recording: 0.58, tooloud: 0.93 }[state] ?? 0.42,
    hold: { recording: 0.74, tooloud: 0.97 }[state] ?? 0.61,
    quiet: false,
    silent: false,
    inputWave: wave(47, 90, [[0.3, 0.38]]),
    liveWave: wave(91, 120, [[0.62, 1]]),
    liveAt: 62,
    hear,
    meLevel: 80,
    musicLevel: 60,
    clickLevel: 50,
    reverb: true,
    countInOnly: false,
    listening,
    line: guitar,
    micName: guitar ? devices.interface : devices.mic,
    outName: { bluetooth: devices.bluetooth, quick: devices.wired }[listening] || devices.speakers,
    shiftMs: { quick: guitar ? 12 : 18, late: 47 }[listening] ?? null,
    apLine: !keyName
      ? W.autoPitchNeedsKey
      : `${fill(W.autoPitchHint, project.key)} ${hear ? W.autoPitchLive : W.autoPitchAfter}`,
    autoPitch: Boolean(keyName),
    keyFound: project.key,
    takeNumber: state === 'aftertake' ? 1 : 3,
    count: { beat: 3, of: 4 },
    takes: {
      edges: set.edges,
      pick: set.pick,
      chosenPart: set.chosenPart,
      earlier: set.earlier || 0,
      rows: set.rows.map((r) => ({
        n: r.n,
        renaming: r.renaming ?? null,
        waves: set.pick.map((_, i) =>
          r.covers[0] > i || i > r.covers[1] ? null : wave(r.seeds[i], 28, r.quiet[i])
        ),
      })),
    },
    tuner: { string: 0, note: 'E', needle: 38, words: W.tunerLow },
    amp: guitar ? { on: true, gain: 45, bright: 60, echo: false, reverb: true } : null,
    keyName,
  };
}

const BAR = {
  empty: { status: W.ready, position: '1.1' },
  counting: { transport: 'recording', status: W.countingIn, position: '4.3' },
  recording: { transport: 'recording', status: fill(W.recordingTake, 3), position: '7.2' },
  tooloud: { transport: 'recording', status: fill(W.recordingTake, 3), position: '7.2' },
  aftertake: { status: W.ready, position: '1.1' },
  takes: { status: W.playing, playing: true, position: '9.3', loop: true, range: [5, 12] },
  manytakes: { status: W.playing, playing: true, position: '9.3', loop: true, range: [5, 12] },
  guitar: { status: W.ready, position: '1.1' },
  asking: { status: W.micAskingStatus, position: '1.1' },
  blocked: { status: W.micBlockedStatus, position: '1.1' },
  noinput: { status: W.noMicStatus, position: '1.1' },
};

const notice = (role, tone, words, action) => (
  <div role={role} className={`sb-notice sb-notice-${tone}`}>
    <p>{words}</p>
    {action}
  </div>
);
const act = (word, tone) => (
  <Button tone={tone} onClick={noop}>
    {word}
  </Button>
);
const NOTICES = {
  dropouts: notice(
    'alert',
    'trouble',
    <>
      <strong>{W.dropouts}</strong> <span>{fill(W.dropoutsCount, 7)}</span>
    </>,
    act(W.settings)
  ),
  storage: notice('alert', 'caution', fill(W.storageLow, 6), act(W.freeSpace)),
  offline: notice('status', 'quiet', W.offline),
  missing: notice('alert', 'trouble', W.missingFile, act(W.findFiles, 'ink')),
  deleted: notice('status', 'quiet', fill(W.takeDeleted, 4), act(W.undo)),
};

function Record({ state, listening, firstTake, notice: note, menu, box }) {
  const [anchor, setAnchor] = useState(null);
  const root = useRef(null);
  useMoreMarks(root);
  const v = view(state, { listening, firstTake, notice: note });
  const waiting = ['asking', 'blocked', 'noinput'].includes(state);
  const ready = state === 'empty' || state === 'guitar' || state === 'aftertake';
  const bar = state !== 'loading' && {
    ...BAR[state],
    line: ready ? fill(W.recordsTo, v.track.name) : undefined,
    click: true,
    countIn: fill(W.countIn, W.oneBar),
    canUndo: true,
    canRedo: true,
    onUndo: noop,
    onRedo: noop,
    onStart: noop,
    onPlay: noop,
    onRecord: waiting ? undefined : noop,
    onClick: noop,
    onCountIn: setAnchor,
    onLoop: noop,
  };
  const opens = { sound: 'sound', addTrack: 'kind', trackMenu: 'track' };
  const on = new Proxy(
    {},
    {
      get: (_, key) =>
        key === 'amp'
          ? { on: noop, gain: noop, bright: noop, echo: noop, reverb: noop }
          : opens[key] && opens[key] === menu
            ? setAnchor
            : noop,
    }
  );
  const menus = {
    sound: () => soundMenu('clean', () => {}, all),
    countin: () => countInMenu({ bars: 1, always: false }, { bars: noop, always: noop }),
    kind: () => trackKindMenu(all),
    track: () => trackMenu(lead.name, all),
  };
  return (
    <div className="sb" ref={root}>
      <div className="sb-frame" inert={box || anchor ? '' : undefined}>
        <Header place="record" {...header(v.keyName ?? W.keyNone.replace('Key: ', ''))} />
        {NOTICES[note]}
        <main className="sb-main">
          <RecordView v={v} on={on} />
        </main>
        {bar && <ActionBar {...bar} />}
        <TabStrip place="record" host={host} />
      </div>
      {anchor && menu && (
        <Menu {...menus[menu]()} anchor={anchor} onClose={() => setAnchor(null)} />
      )}
      {box}
    </div>
  );
}

const newer = (
  <div className="sb-scrim is-centre">
    <div className="sb-box" role="alertdialog" aria-modal="true" aria-label={W.newerTitle}>
      <h2>{W.newerTitle}</h2>
      <p>{W.newerHow}</p>
      <div className="sb-row">
        {[W.reload, W.openCopy, W.cancel].map((word, i) => (
          <Button key={word} tone={i ? 'plain' : 'ink'} className="sb-big" onClick={noop}>
            {word}
          </Button>
        ))}
      </div>
    </div>
  </div>
);

function Timing({ state }) {
  const wired = state === 'quick' || state === 'headphones';
  const out = wired ? devices.wired : state === 'bluetooth' ? devices.bluetooth : devices.speakers;
  return (
    <div className="sb">
      <div className="sb-frame">
        <Header place="record" {...header(project.key)} />
        <main className="sb-main">
          <TimingView
            state={state}
            ms={{ quick: 18, late: 47 }[state]}
            micName={devices.mic}
            outName={out}
            on={all}
          />
        </main>
        <ActionBar {...timingBar(state, 60, all)} />
        <TabStrip place="record" host={host} />
      </div>
    </div>
  );
}

const quick = { listening: 'quick' };
const RECORD = {
  record_empty: ['empty', { firstTake: true }],
  record_asking: ['asking', { firstTake: true }],
  record_blocked: ['blocked', { firstTake: true }],
  'record_no-input': ['noinput', { firstTake: true }],
  'record_over-a-beat': ['empty', quick],
  'record_counting-in': ['counting', quick],
  record_recording: ['recording', quick],
  'record_too-loud': ['tooloud', quick],
  'record_after-take': ['aftertake', { firstTake: true }],
  record_takes: ['takes'],
  'record_many-takes': ['manytakes', { notice: 'deleted' }],
  record_guitar: ['guitar', quick],
  record_late: ['empty', { listening: 'late' }],
  record_bluetooth: ['empty', { listening: 'bluetooth' }],
  record_dropouts: ['recording', { notice: 'dropouts' }],
  record_storage: ['takes', { notice: 'storage' }],
  record_offline: ['empty', { ...quick, notice: 'offline' }],
  'record_missing-file': ['empty', { ...quick, notice: 'missing' }],
  record_loading: ['loading'],
  'record_newer-version': ['loading', { box: newer }],
  menu_sound: ['empty', { ...quick, menu: 'sound' }],
  'menu_count-in': ['empty', { ...quick, menu: 'countin' }],
  'menu_track-kind': ['empty', { ...quick, menu: 'kind' }],
  menu_track: ['empty', { ...quick, menu: 'track' }],
};
const TIMING = {
  'timing-check': 'ready',
  'timing-check_headphones': 'headphones',
  'timing-check_listening': 'listening',
  'timing-check_quick': 'quick',
  'timing-check_late': 'late',
  'timing-check_bluetooth': 'bluetooth',
};
/** The screen itself: a project with takes, or none, over the scripted recorder. */
async function real(name) {
  const recorder = fakeRecorder({ rate: 1000 });
  const doc = newDocument({ id: 'p', name: project.name, now: 0, beat: true });
  if (name === 'real_takes') {
    let t = newTrack('voice-1', 'voice', W.voice);
    for (let i = 0; i < 3; i += 1) {
      const id = `a${i}`;
      recorder.records.set(id, { id, project: 'p', done: true, data: new Float32Array(1) });
      t = addTake(t, {
        audio: id,
        from: 5,
        to: 13,
        skip: 0,
        shift: 0,
        peaks: wave(61 + i, 400),
      });
    }
    doc.record.tracks = [pickPart(t, 1, 1)];
  }
  if (name === 'real_guitar') doc.record.tracks = [newTrack('g', 'guitar', W.guitar)];
  if (name === 'real_blocked') {
    recorder.set({ mic: 'blocked' });
    recorder.open = async () => {};
  }
  const session = {
    state: { history: { now: doc, past: [], future: [] } },
    subscribe: () => () => {},
    commit: noop,
    undo: noop,
    redo: noop,
  };
  return (
    <RecordScreen
      session={session}
      sound={fakeSound()}
      recorder={recorder}
      page={name === 'real_timing' ? 'timing' : ''}
      go={noop}
      host={{ ...host, onLibrary: undefined, onSettings: undefined, onMore: undefined }}
      header={header(project.key)}
    />
  );
}

export async function pictureNode(name) {
  if (name.startsWith('real_')) return real(name);
  if (TIMING[name]) return <Timing state={TIMING[name]} />;
  const [state, options] = RECORD[name] || RECORD.record_empty;
  return <Record state={state} {...options} />;
}
