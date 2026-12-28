// Every reference picture: a name, the map node it shows, and the screen.
// docs/web-daw/design/reference/<name>_<width>x<height>.png is rendered from here.
import { RecordPlace } from './RecordPlace.jsx';
import { ChopPage, MakePlace } from './MakePlace.jsx';
import {
  CountInMenu,
  EffectMenu,
  EffectSheet,
  FileMoreSheet,
  HearSheet,
  HelpMoreSheet,
  KeyMenu,
  MakeMoreMenu,
  MoreMenu,
  ProjectMenu,
  SoundMenu,
  TrackKindMenu,
  TrackMenu,
} from './Menus.jsx';
import { ArrangeMode, PlayMode } from './Modes.jsx';
import { FinishPage, MixPlace } from './MixPlace.jsx';
import {
  BringInPage,
  FirstRun,
  LibraryDrawer,
  NewerVersionBox,
  SettingsPage,
  TimingCheckPage,
} from './Pages.jsx';

export const SIZES = [
  { name: 'laptop', width: 1440, height: 900 },
  { name: 'small', width: 1024, height: 640 },
  { name: 'phone', width: 390, height: 844 },
];
// A phone on its side. Only the scenes marked `landscape` are drawn at this size.
export const LANDSCAPE = { name: 'landscape', width: 844, height: 390 };

export const SCENES = [
  { name: 'first-run', node: 'record', render: () => <FirstRun /> },
  {
    name: 'record_empty',
    node: 'record',
    render: () => <RecordPlace state="empty" firstTake />,
  },
  { name: 'record_asking', node: 'record', render: () => <RecordPlace state="asking" firstTake /> },
  {
    name: 'record_blocked',
    node: 'record',
    render: () => <RecordPlace state="blocked" firstTake />,
  },
  {
    name: 'record_no-input',
    node: 'record',
    render: () => <RecordPlace state="noinput" firstTake />,
  },
  {
    name: 'record_over-a-beat',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" />,
  },
  {
    name: 'record_counting-in',
    node: 'record',
    landscape: true,
    render: () => <RecordPlace state="counting" listening="quick" />,
  },
  {
    name: 'record_recording',
    node: 'record',
    landscape: true,
    render: () => <RecordPlace state="recording" listening="quick" />,
  },
  {
    name: 'record_too-loud',
    node: 'record',
    landscape: true,
    render: () => <RecordPlace state="tooloud" listening="quick" />,
  },
  {
    name: 'record_after-take',
    node: 'record',
    render: () => <RecordPlace state="aftertake" firstTake />,
  },
  {
    name: 'record_takes',
    node: 'takes',
    render: () => <RecordPlace state="takes" />,
  },
  {
    name: 'record_many-takes',
    node: 'takes',
    render: () => <RecordPlace state="manytakes" notice="deleted" />,
  },
  {
    name: 'record_notes',
    node: 'notes',
    render: () => <RecordPlace state="notes" />,
  },
  {
    name: 'record_guitar',
    node: 'tuner',
    landscape: true,
    render: () => <RecordPlace state="guitar" listening="quick" />,
  },
  {
    name: 'record_late',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="late" />,
  },
  {
    name: 'record_bluetooth',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="bluetooth" />,
  },
  {
    name: 'record_dropouts',
    node: 'record',
    render: () => <RecordPlace state="recording" notice="dropouts" />,
  },
  {
    name: 'record_storage',
    node: 'record',
    render: () => <RecordPlace state="takes" notice="storage" />,
  },
  {
    name: 'record_offline',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" notice="offline" />,
  },
  {
    name: 'record_missing-file',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" notice="missing" />,
  },
  { name: 'record_loading', node: 'record', render: () => <RecordPlace state="loading" /> },
  {
    name: 'record_newer-version',
    node: 'record',
    render: () => <RecordPlace state="loading" over={<NewerVersionBox />} />,
  },
  {
    name: 'timing-check',
    node: 'timing-check',
    render: () => <TimingCheckPage state="ready" />,
  },
  {
    name: 'timing-check_headphones',
    node: 'timing-check',
    render: () => <TimingCheckPage state="headphones" />,
  },
  {
    name: 'timing-check_listening',
    node: 'timing-check',
    render: () => <TimingCheckPage state="listening" />,
  },
  {
    name: 'timing-check_quick',
    node: 'timing-check',
    render: () => <TimingCheckPage state="quick" />,
  },
  {
    name: 'timing-check_late',
    node: 'timing-check',
    render: () => <TimingCheckPage state="late" />,
  },
  {
    name: 'timing-check_bluetooth',
    node: 'timing-check',
    render: () => <TimingCheckPage state="bluetooth" />,
  },
  { name: 'make_pads', node: 'make', landscape: true, render: () => <MakePlace state="pads" /> },
  { name: 'make_how-hard', node: 'make', render: () => <MakePlace state="hard" /> },
  { name: 'make_empty', node: 'make', render: () => <MakePlace state="empty" /> },
  {
    name: 'make_bass',
    node: 'make',
    sizes: ['phone'],
    render: () => <MakePlace state="bass" />,
  },
  { name: 'make_notes', node: 'make', landscape: true, render: () => <MakePlace state="notes" /> },
  { name: 'make_no-midi', node: 'make', render: () => <MakePlace state="notes" noMidi /> },
  { name: 'make_chop', node: 'chop', landscape: true, render: () => <ChopPage /> },
  { name: 'mix_levels', node: 'chain', landscape: true, render: () => <MixPlace state="levels" /> },
  {
    name: 'mix_chain',
    node: 'chain',
    sizes: ['phone'],
    render: () => <MixPlace state="levels" phone="chain" />,
  },
  {
    name: 'mix_effect',
    node: 'chain',
    sizes: ['phone'],
    render: () => <MixPlace state="levels" phone="chain" over={<EffectSheet />} />,
  },
  { name: 'mix_help', node: 'mix-help', render: () => <MixPlace state="help" /> },
  {
    name: 'mix_help-start',
    node: 'mix-help',
    sizes: ['phone'],
    render: () => <MixPlace state="levels" phone="help-start" />,
  },
  {
    name: 'mix_help-more',
    node: 'mix-help',
    sizes: ['phone'],
    render: () => <MixPlace state="help" over={<HelpMoreSheet />} />,
  },
  { name: 'finish', node: 'finish', landscape: true, render: () => <FinishPage state="ready" /> },
  {
    name: 'finish_checks',
    node: 'finish',
    sizes: ['phone'],
    render: () => <FinishPage state="ready" step="check" />,
  },
  {
    name: 'finish_exporting',
    node: 'finish',
    render: () => <FinishPage state="exporting" step="file" />,
  },
  {
    name: 'finish_more',
    node: 'finish',
    sizes: ['laptop', 'small'],
    render: () => <FinishPage state="more" />,
  },
  {
    name: 'finish_file',
    node: 'finish',
    sizes: ['phone'],
    render: () => <FinishPage state="more" step="file" />,
  },
  {
    name: 'finish_file-more',
    node: 'finish',
    sizes: ['phone'],
    render: () => <FinishPage state="more" step="file" over={<FileMoreSheet />} />,
  },
  { name: 'finish_done', node: 'finish', render: () => <FinishPage state="done" /> },
  { name: 'bring-in', node: 'bring-in', render: () => <BringInPage state="empty" /> },
  { name: 'bring-in_files', node: 'bring-in', render: () => <BringInPage state="files" /> },
  {
    name: 'library',
    node: 'library',
    render: () => <RecordPlace state="empty" listening="quick" over={<LibraryDrawer />} />,
  },
  {
    name: 'library_empty',
    node: 'library',
    render: () => <FirstRun over={<LibraryDrawer empty />} />,
  },
  {
    name: 'library_loops',
    node: 'library',
    render: () => <MakePlace state="pads" over={<LibraryDrawer tab="loops" />} />,
  },
  { name: 'play', node: 'play', landscape: true, render: () => <PlayMode /> },
  { name: 'arrange', node: 'arrange', landscape: true, render: () => <ArrangeMode /> },
  // Every menu, open. A scene with `sizes` is drawn only at those sizes.
  {
    name: 'menu_sound',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" over={<SoundMenu />} />,
  },
  {
    name: 'menu_count-in',
    node: 'record',
    sizes: ['laptop', 'small'],
    render: () => <RecordPlace state="empty" listening="quick" over={<CountInMenu />} />,
  },
  {
    name: 'menu_more',
    node: 'record',
    sizes: ['phone'],
    render: () => <RecordPlace state="empty" listening="quick" over={<MoreMenu />} />,
  },
  {
    name: 'record_what-i-hear',
    node: 'record',
    sizes: ['phone'],
    render: () => <RecordPlace state="empty" listening="quick" over={<HearSheet />} />,
  },
  {
    name: 'menu_make-more',
    node: 'make',
    sizes: ['phone'],
    render: () => <MakePlace state="pads" over={<MakeMoreMenu />} />,
  },
  {
    name: 'menu_project',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" over={<ProjectMenu />} />,
  },
  {
    name: 'menu_track-kind',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" over={<TrackKindMenu />} />,
  },
  {
    name: 'menu_track',
    node: 'record',
    render: () => <RecordPlace state="empty" listening="quick" over={<TrackMenu />} />,
  },
  {
    name: 'menu_key',
    node: 'record',
    render: () => <RecordPlace state="empty" firstTake over={<KeyMenu />} />,
  },
  {
    name: 'menu_effect',
    node: 'chain',
    render: () => <MixPlace state="levels" over={<EffectMenu />} />,
  },
  { name: 'settings', node: 'settings', render: () => <SettingsPage /> },
  {
    name: 'settings_sound',
    node: 'settings',
    sizes: ['phone'],
    render: () => <SettingsPage open="sound" />,
  },
  {
    name: 'settings_no-midi',
    node: 'settings',
    render: () => <SettingsPage noMidi open="controllers" />,
  },
];

export function scene(name) {
  return SCENES.find((item) => item.name === name);
}
