// The approved pictures' states of the shell's own screens, and the states they have none of
// (placeholders, the list of projects, the rename box). No sound, nothing saved.
import { useState } from 'react';
import { BringIn } from './BringIn.jsx';
import { MakeScreen } from '../make/MakeScreen.jsx';
import { pictureProps } from '../make/pictures.js';
import { FirstRun } from './FirstRun.jsx';
import { Placeholder } from './Placeholder.jsx';
import { Library } from './Library.jsx';
import { ProblemBox, ProjectMenu, RenameBox } from './overlays.jsx';
import { musicTrack, stemOfName } from './audioFiles.js';
import { newDocument } from './document.js';
import { W } from './words.js';

const noop = () => {};
const all = { onSing: noop, onSongs: noop, onBringIn: noop, onLibrary: noop, onSettings: noop };
// The approved picture's five projects: a track of one take for each colour in its row.
export const PICTURE_DAY = Date.now();
export const saved = [
  ['Night Ferry', 92, 9, 'minor', ['vox', 'gtr', 'drm', 'bas', 'key'], 192, 0],
  ['Slow Glass', 120, 0, 'major', ['vox', 'key', 'drm'], 168, 4],
  ['Paper Lanterns', 84, 4, 'minor', ['vox', 'gtr', 'bas'], 245, 5],
  ['Untitled, 21 December', 100, 9, 'minor', ['drm'], 42, 12],
  ['Harbour Lights (brought in)', 128, 5, 'major', ['vox', 'drm', 'bas', 'oth'], 210, 24],
].map(([name, bpm, tonic, mode, stems, seconds, ago], i) => {
  const doc = newDocument({ id: String(i), name, now: PICTURE_DAY - ago * 86400000 });
  const tracks = stems.map((stem) =>
    musicTrack(
      { id: stem, name: stem, stem, audio: stem, seconds, data: new Float32Array(64) },
      bpm
    )
  );
  return {
    ...doc,
    tempoMap: [{ beat: 0, bpm }],
    key: { tonic, mode },
    record: { ...doc.record, beat: false, tracks },
  };
});
const shelf = (docs) => ({
  state: { history: docs.length ? { now: docs[0] } : null },
  list: async () => docs,
  usage: async () => ({ used: docs.length ? 1.2e9 : 0, quota: 8e9 }),
  deleted: () => ({}),
});
const drawer = (docs) => (
  <Library
    session={shelf(docs)}
    onClose={noop}
    onOpen={noop}
    onNew={noop}
    onFile={noop}
    onBringIn={noop}
    starts={[
      ['sing', W.startSing, W.startSingHint, noop],
      ['beat', W.startBeat, W.startBeatHint, noop],
      ['songs', W.startPlay, W.startPlayHint, noop],
    ]}
  />
);
const header = {
  host: { saved: true, onRecordPlace: noop, onMakePlace: noop, onMix: noop, onProject: noop },
  name: 'Night Ferry',
  tempo: 92,
  keyName: 'A minor',
  onTempo: noop,
  onTap: noop,
  onKeyMenu: noop,
};

// The picture's five files, without their audio.
const brought = ['Vocals', 'Drums', 'Bass', 'Guitar', 'Keys'].map((part) => ({
  name: `Harbour Lights - ${part}.wav`,
  type: 'audio/wav',
}));
const read = async (file) => ({
  name: file.name,
  stem: stemOfName(file.name),
});
const look = () => ({ bpm: 128, tonic: 5, mode: 'major' });

function WithProjectMenu({ make }) {
  const [anchor, setAnchor] = useState(null);
  return (
    <MakeScreen
      {...make}
      host={{ ...make.host, onProject: setAnchor }}
      overlay={
        anchor && (
          <ProjectMenu
            anchor={anchor}
            onClose={() => setAnchor(null)}
            onRename={noop}
            onNew={noop}
            onOpen={noop}
            onSaveCopy={noop}
            onVersions={noop}
            onBringIn={noop}
          />
        )
      }
    />
  );
}

export async function pictureNode(name) {
  // As the picture draws it (every way in enabled), and as the app really shows it today.
  if (name === 'first-run') return <FirstRun host={all} onBeat={noop} onOpen={noop} />;
  if (name === 'first-run_real')
    return (
      <FirstRun
        host={{ onSongs: noop, onBringIn: noop }}
        songsHint={W.demoHint}
        onBeat={noop}
        onOpen={noop}
      />
    );
  if (name === 'bring-in' || name === 'bring-in_files')
    return (
      <BringIn
        host={{ onLibrary: noop, onSettings: noop }}
        dropped={name === 'bring-in' ? null : brought}
        onTaken={noop}
        onBack={noop}
        onMake={noop}
        read={read}
        look={look}
      />
    );
  if (name === 'mix')
    return (
      <Placeholder
        place="mix"
        line={W.mixNotBuilt}
        header={header}
        bar={{ canUndo: true, canRedo: false, onUndo: noop, onRedo: noop }}
      />
    );
  const make = await pictureProps('make_pads');
  if (name === 'library_empty')
    return (
      <FirstRun
        host={{ onSongs: noop, onBringIn: noop, onLibrary: noop }}
        onBeat={noop}
        onOpen={noop}
        overlay={drawer([])}
      />
    );
  const over = {
    library: drawer(saved),
    library_loops: drawer(saved),
    rename: <RenameBox name="Night Ferry" onDone={noop} onClose={noop} />,
    newer: <ProblemBox problem="newer" onClose={noop} />,
  }[name];
  if (name === 'menu_project') return <WithProjectMenu make={make} />;
  return <MakeScreen {...make} overlay={over} />;
}
