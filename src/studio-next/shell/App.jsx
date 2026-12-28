// The app: first run, then Record, Make, Arrange and Mix over one project. `path` is what follows
// /studio/next; `go` changes it.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { analyzeAutoKey } from '../../loop/autoKey.js';
import '../../fonts.css';
import '../mock/blocks.css';
import './shell.css';
import { MakeScreen } from '../make/MakeScreen.jsx';
import { ShellMix } from '../mix/ShellMix.jsx';
import { ArrangePlace } from '../timeline/ArrangePlace.jsx';
import { RecordScreen } from '../record/RecordScreen.jsx';
import { createRigRecorder } from '../record/engineRig.js';
import { createRecorder } from '../record/recorder.js';
import { setKey } from '../make/project.js';
import { createTakeStore } from '../record/takeStore.js';
import { newTrack, retime } from '../record/takes.js';
import { BringIn } from './BringIn.jsx';
import { FirstRun } from './FirstRun.jsx';
import {
  archiveName,
  deleteRecordings,
  download,
  missingAudio,
  openArchive,
  packArchive,
  takeAudioIds,
  unused,
} from './archive.js';
import { isAudioFile, readAudioFile, storeAudio, titleOf, tracksFor } from './audioFiles.js';
import { demoDocument } from './demo.js';
import { Library } from './Library.jsx';
import { MissingBox } from './MissingBox.jsx';
import { fromMake, toMake } from './document.js';
import { keyMenu, keyNameOf } from './keyMenu.jsx';
import { FreeSpaceBox, ProblemBox, ProjectMenu, RenameBox, VersionsMenu } from './overlays.jsx';
import { createSession } from './session.js';
import { getSound } from './sound.js';
import { createStore } from './store.js';
import { clampTempo, useTap } from './tempo.js';
import { Menu } from './ui.jsx';
import { W, fill } from './words.js';

const isProjectFile = (file) => /\.zip$/i.test(file.name);

/** A project changed by Make's flat shape. A new tempo moves where files brought in end. */
function withMade(now, make) {
  const before = toMake(now);
  const next = make(before);
  if (next === before) return now;
  const made = fromMake(now, next);
  return next.tempo === before.tempo ? made : { ...made, record: retime(made.record, next.tempo) };
}

/** The first voice or guitar recording, for the key finder; null when there is none. */
const firstTakeOf = (doc) =>
  doc?.record?.tracks.find((t) => t.kind !== 'music' && t.takes.length)?.takes[0] ?? null;

let shared = null;
const sharedSession = () => (shared ||= createSession(createStore(), { word: W.project }));
const recorders = new WeakMap(); // one per audio context, and one per engine
const recorderFor = (context, rig) => {
  const key = rig || context;
  if (!recorders.has(key))
    recorders.set(key, rig ? createRigRecorder(context, rig) : createRecorder(context));
  return recorders.get(key);
};

export function App({
  path,
  go,
  session: given,
  sound: makeSound = getSound,
  recorder: makeRecorder = recorderFor,
}) {
  const session = useMemo(() => given || sharedSession(), [given]);
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  const [sound, setSound] = useState(null);
  const [soundFailed, setSoundFailed] = useState(false);
  const [over, setOver] = useState(null);
  const [autoPlay, setAutoPlay] = useState(false);
  const [, place = '', page = ''] = path.split('/');
  const doc = state.history?.now;
  const [said, setSaid] = useState(null); // something that happened, shown for a while
  const [dropped, setDropped] = useState(null);
  const [missing, setMissing] = useState([]);
  const fileInput = useRef(null);
  const bringing = place === 'bring-in';

  const wantSound = useCallback(
    () =>
      makeSound().then(setSound, (error) => {
        console.error(error);
        setSoundFailed(true);
      }),
    [makeSound]
  );
  useEffect(() => {
    if (!place || place === 'bring-in') return;
    session.start();
    if (place === 'make' || place === 'record') wantSound();
  }, [place, session, wantSound]);

  // The engine's recorder while the engine is the one playing; it is not for every project.
  const rig = sound?.rig ?? null;
  const recorder = useMemo(
    () => (place === 'record' && sound?.context ? makeRecorder(sound.context, rig) : null),
    [place, sound, rig, makeRecorder]
  );
  // Anything done in Make puts the beat into the song.
  const commitMake = useCallback(
    (make, tag) =>
      session.commit((now) => {
        const made = withMade(now, make);
        return made === now ? now : { ...made, record: { ...made.record, beat: true } };
      }, tag),
    [session]
  );
  // The header's tempo and key: a change to the song that does not put a beat into it.
  const commitSong = useCallback(
    (make, tag) => session.commit((now) => withMade(now, make), tag),
    [session]
  );
  const project = useMemo(() => doc && toMake(doc), [doc]);
  const data = useMemo(
    () => ({
      project,
      commit: commitMake,
      undo: session.undo,
      redo: session.redo,
      canUndo: state.history?.past.length > 0,
      canRedo: state.history?.future.length > 0,
    }),
    [project, commitMake, session, state.history]
  );
  const setTempo = (bpm) => commitSong((p) => ({ ...p, tempo: clampTempo(bpm) }), 'tempo');
  const tap = useTap(setTempo);

  // Undo and redo from the keyboard where the screen does not do it itself (Make and Record do).
  useEffect(() => {
    if (place !== 'mix' && place !== 'arrange') return undefined;
    const down = (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      if (event.target.closest?.('input, textarea')) return;
      event.preventDefault();
      if (event.shiftKey) session.redo();
      else session.undo();
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, [place, session]);

  const close = () => setOver(null);
  const openProject = async (id) => {
    close();
    if (await session.open(id)) go(place ? `/${place}` : '/make');
  };
  // ------------------------------------------------------------ files
  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(() => setSaid(null), 8000);
    return () => clearTimeout(timer);
  }, [said]);

  /** A new project from files: one music track each, on bar 1. */
  const bringIn = async (files, found) => {
    const names = files.map((f) => titleOf(f.name));
    const shared = names[0].split(' - ')[0];
    const stemsOfOne = files.length > 1 && names.every((n) => n.startsWith(`${shared} - `));
    const name = stemsOfOne ? shared : names[0];
    // The song's name is the project's, so a track keeps only what tells it apart.
    const named = stemsOfOne
      ? files.map((f) => ({ ...f, name: f.name.slice(f.name.indexOf(' - ') + 3) }))
      : files;
    await session.create({
      name,
      make: async (made) => {
        const bpm = clampTempo(found?.bpm ?? made.tempoMap[0].bpm);
        const tracks = await tracksFor(named, { project: made.id, bpm });
        return {
          ...made,
          updatedAt: made.createdAt + 1, // it holds something: not to be used again as empty
          tempoMap: [{ beat: 0, bpm }],
          key: found?.tonic == null ? made.key : { tonic: found.tonic, mode: found.mode },
          record: { beat: false, tracks },
        };
      },
    });
    wantSound();
    go('/record');
  };

  /** Files added to the open project, as more music tracks, in one step of Undo. */
  const addMusic = async (files) => {
    const now = session.state.history?.now;
    if (!now) return;
    const read = [];
    for (const file of files) {
      const got = isAudioFile(file) ? await readAudioFile(file) : null;
      if (got) read.push(got);
      else setSaid({ trouble: `${file.name}: ${W.fileFailed}` });
    }
    if (!read.length) return;
    const tracks = await tracksFor(read, { project: now.id, bpm: now.tempoMap[0].bpm });
    session.commit((d) => {
      if (d.id !== now.id) return d;
      // A project with nothing recorded yet keeps its voice track, so there is one to sing on.
      const have = d.record.tracks.length
        ? d.record.tracks
        : [newTrack('voice-1', 'voice', W.voice)];
      return { ...d, record: { ...d.record, tracks: [...have, ...tracks] } };
    });
  };

  const openFile = async (file) => {
    const found = await openArchive(new Uint8Array(await file.arrayBuffer()));
    if (!found) {
      setSaid({ trouble: W.notProjectFile });
      return;
    }
    await session.copy(found, found.name);
    wantSound();
    go('/record');
  };

  // A file dropped anywhere on the page.
  const takeFiles = (files) => {
    if (!files.length) return;
    if (files.length === 1 && isProjectFile(files[0])) openFile(files[0]);
    else if (!place || bringing || !session.state.history) {
      setDropped(files);
      go('/bring-in');
    } else addMusic(files);
  };
  const dropRef = useRef(takeFiles);
  dropRef.current = takeFiles;
  useEffect(() => {
    const files = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
    const over = (event) => files(event) && event.preventDefault();
    const drop = (event) => {
      // A screen that takes files of its own has already had them.
      if (!files(event) || event.defaultPrevented) return;
      event.preventDefault();
      dropRef.current([...event.dataTransfer.files]);
    };
    addEventListener('dragover', over);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragover', over);
      removeEventListener('drop', drop);
    };
  }, []);

  const saveCopy = async () => {
    const now = session.state.history.now;
    const made = await packArchive(now);
    const name = archiveName(now);
    download(made.bytes, name);
    setSaid(made.missing ? { trouble: W.missingFile } : { text: fill(W.savedToDownloads, name) });
  };

  // Which takes' audio is not on this device.
  const takeKey = doc ? takeAudioIds(doc).join() : '';
  const checkMissing = useCallback(async () => {
    const now = session.state.history?.now;
    setMissing(now ? await missingAudio(now) : []);
  }, [session]);
  useEffect(() => {
    if (takeKey) checkMissing().catch(() => {});
    else setMissing([]);
  }, [takeKey, checkMissing]);
  const supply = async (id, file) => {
    const got = await readAudioFile(file);
    if (!got) return false;
    const now = session.state.history.now;
    const stereo = now.record.tracks.some((t) =>
      t.takes.some((k) => k.audio === id && k.channels === 2)
    );
    const audio = stereo ? (got.sides ?? [got.data, got.data]) : got.data;
    await storeAudio(audio, { project: now.id, id });
    await recorder?.reload?.(id);
    await checkMissing();
    return true;
  };

  const findUnused = useCallback(
    async (history) => unused(await session.references({ history })),
    [session]
  );
  const freeSpace = async (history, ids) => {
    if (!history) return deleteRecordings(ids);
    await session.forgetHistory();
    return deleteRecordings((await findUnused(true)).ids);
  };

  const findKey = async () => {
    const take = firstTakeOf(session.state.history?.now);
    if (!take) return;
    const store = createTakeStore();
    const [record, data] = await Promise.all([store.get(take.audio), store.samples(take.audio)]);
    const key = data && analyzeAutoKey(data, record.rate);
    if (!key?.valid || key.evidence === 'insufficient') {
      setSaid({ trouble: W.keyNotFound });
      return;
    }
    commitSong((p) => setKey(p, key.root, key.minor ? 'minor' : 'major'));
    setSaid({ text: fill(W.keyIs, keyNameOf(key.root, key.minor ? 'minor' : 'major')) });
  };

  const openLibrary = () => setOver({ kind: 'library' });
  const host = {
    onLibrary: openLibrary,
    saved: state.saving === 'saved' || state.saving === 'saving',
    onRecordPlace: () => go('/record'),
    onMakePlace: () => go('/make'),
    onMix: () => go('/mix'),
    onArrange: () => go('/arrange'),
    onProject: (anchor) => setOver({ kind: 'project', anchor }),
    onFreeSpace: () => setOver({ kind: 'space' }),
    onFindFiles: missing.length ? () => setOver({ kind: 'missing' }) : undefined,
    onAddFiles: addMusic,
  };
  // "Play a song": the demo, made once and opened again while nothing has been done to it.
  const playDemo = async () => {
    wantSound();
    const made = (await session.list()).find(
      (d) => d.name === W.demoName && d.updatedAt === d.createdAt
    );
    if (made) await session.open(made.id);
    else await session.create({ beat: true, name: W.demoName, make: demoDocument });
    setAutoPlay(true);
    go('/make');
  };
  // "Make a beat": a project nothing has been done to yet is used again, not piled up.
  const makeBeat = async () => {
    wantSound();
    const id = session.state.history?.now.id;
    if (!id) await session.start();
    const now = session.state.history?.now;
    if (!now || now.updatedAt !== now.createdAt) await session.create({ beat: true });
    else if (!now.record.beat)
      session.commit((d) => ({ ...d, record: { ...d.record, beat: true } }));
    setAutoPlay(true);
    go('/make');
  };

  // "Sing": a new project with no beat, on Record.
  const sing = async () => {
    wantSound();
    await session.start();
    const now = session.state.history?.now;
    if (now && (now.updatedAt !== now.createdAt || now.record.beat)) await session.create();
    go('/record');
  };

  let overlay = null;
  if (state.problem)
    overlay = <ProblemBox problem={state.problem} onClose={session.clearProblem} />;
  else if (over?.kind === 'project')
    overlay = (
      <ProjectMenu
        anchor={over.anchor}
        onClose={() => setOver((o) => (o?.kind === 'project' ? null : o))}
        onRename={() => setOver({ kind: 'rename', anchor: over.anchor })}
        onNew={async () => {
          close();
          await session.create();
        }}
        onOpen={openLibrary}
        onSaveCopy={saveCopy}
        onVersions={() => setOver({ kind: 'versions', anchor: over.anchor })}
        onBringIn={() => go('/bring-in')}
        onFreeSpace={host.onFreeSpace}
        onFindFiles={host.onFindFiles}
      />
    );
  else if (over?.kind === 'versions')
    overlay = (
      <VersionsMenu
        anchor={over.anchor}
        onClose={close}
        session={session}
        onPick={async (n) => {
          close();
          const old = await session.version(n);
          if (old) await session.copy(old, fill(W.copyName, old.name));
        }}
      />
    );
  else if (over?.kind === 'space')
    overlay = (
      <FreeSpaceBox session={session} find={findUnused} onDelete={freeSpace} onClose={close} />
    );
  else if (over?.kind === 'missing')
    overlay = <MissingBox list={missing} onFile={supply} onClose={close} />;
  else if (over?.kind === 'library')
    overlay = (
      <Library
        session={session}
        onClose={() => setOver((o) => (o?.kind === 'library' ? null : o))}
        onOpen={openProject}
        onNew={async () => {
          close();
          await session.create();
          wantSound();
          go(place && !bringing ? `/${place}` : '/record');
        }}
        onFile={() => fileInput.current.click()}
        onBringIn={() => {
          close();
          go('/bring-in');
        }}
        starts={[
          ['sing', W.startSing, W.startSingHint, () => (close(), sing())],
          ['beat', W.startBeat, W.startBeatHint, () => (close(), makeBeat())],
          ['songs', W.startPlay, W.demoHint, () => (close(), playDemo())],
        ]}
      />
    );
  else if (over?.kind === 'rename')
    overlay = (
      <RenameBox
        name={doc.name}
        onClose={close}
        onDone={(name) => {
          session.rename(name);
          close();
        }}
      />
    );
  else if (over?.kind === 'key' && doc)
    overlay = (
      <Menu
        {...keyMenu(
          doc.key.tonic,
          doc.key.mode,
          (key, mode) => commitSong((p) => setKey(p, key, mode)),
          firstTakeOf(doc) ? findKey : undefined
        )}
        anchor={over.anchor}
        onClose={close}
      />
    );

  const trouble =
    (soundFailed && W.soundFailed) ||
    (state.saving === 'failed' && W.saveFailed) ||
    (state.saving === 'elsewhere' && W.openElsewhere) ||
    (state.lost.length > 0 && W.missingFile) ||
    said?.trouble ||
    null;
  const notice = trouble ? (
    <div role="alert" className="sb-notice sb-notice-trouble">
      <p>{trouble}</p>
    </div>
  ) : said ? (
    <div role="status" className="sb-notice sb-notice-quiet">
      <p>{said.text}</p>
    </div>
  ) : null;
  const picker = (
    <input
      ref={fileInput}
      type="file"
      hidden
      accept=".zip"
      aria-label={W.openFile}
      onChange={(event) => {
        const [file] = event.target.files;
        event.target.value = '';
        close();
        if (file) openFile(file);
      }}
    />
  );

  if (bringing)
    return (
      <div className="sb-app-root">
        <BringIn
          host={{ onLibrary: openLibrary }}
          dropped={dropped}
          onTaken={() => setDropped(null)}
          onBack={() => go(doc ? '/record' : '')}
          onMake={bringIn}
          overlay={overlay}
        />
        {picker}
      </div>
    );
  if (!place)
    return (
      <div className="sb-app-root">
        <FirstRun
          host={{ onSongs: playDemo, onBringIn: () => go('/bring-in'), onLibrary: openLibrary }}
          songsHint={W.demoHint}
          onSing={sing}
          onBeat={makeBeat}
          onOpen={openLibrary}
          notice={notice}
          overlay={overlay}
        />
        {picker}
      </div>
    );
  if (!doc) return <div className="sb sb-app-root">{overlay}</div>;
  const header = {
    host,
    name: doc.name,
    tempo: doc.tempoMap[0].bpm,
    keyName: keyNameOf(doc.key.tonic, doc.key.mode),
    onTempo: setTempo,
    onTap: tap,
    onKeyMenu: (anchor) => setOver({ kind: 'key', anchor }),
  };
  if (place === 'arrange')
    return (
      <div className="sb-app-root">
        <ArrangePlace
          key={doc.id}
          session={session}
          sound={sound}
          wantSound={wantSound}
          header={{ ...header, mode: W.modeArrange }}
          notice={notice}
          overlay={overlay}
        />
        {picker}
      </div>
    );
  if (place === 'make')
    return (
      <div className="sb-app-root">
        <MakeScreen
          key={doc.id}
          data={data}
          sound={sound}
          host={host}
          problem={trouble || said?.text}
          overlay={overlay}
          autoPlay={autoPlay}
          onAutoPlayed={() => setAutoPlay(false)}
        />
        {picker}
      </div>
    );
  if (place === 'mix')
    return (
      <div className="sb-app-root">
        <ShellMix
          key={doc.id}
          doc={doc}
          session={session}
          history={state.history}
          header={header}
          host={host}
          notice={notice}
          overlay={overlay}
          page={page === 'finish' ? 'finish' : 'mix'}
          onPage={(to) => go(to === 'finish' ? '/mix/finish' : '/mix')}
        />
        {picker}
      </div>
    );
  return (
    <div className="sb-app-root">
      <RecordScreen
        key={doc.id}
        session={session}
        sound={sound}
        recorder={recorder}
        page={page}
        go={go}
        host={host}
        header={header}
        problem={trouble}
        said={said?.text}
        overlay={overlay}
      />
      {picker}
    </div>
  );
}
