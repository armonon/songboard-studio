// The words the screens show: the design lock's words file, plus PENDING, the strings that
// file does not have yet. They are listed in docs/web-daw/status/ (B3-make.md and SHELL.md)
// for the file's owner to add; then PENDING goes.
import { W as LOCKED, fill } from '../mock/words.js';

export const PENDING = {
  betaLine: 'Beta: projects stay in this browser only. Save a copy as a file to keep one safe.',
  mayBeErased:
    'This browser may erase projects if the disk fills up. Save a copy of any you want to keep.',
  aboutLink: 'About and source code',
  tightKit: 'Tight',
  dustyKit: 'Dusty',
  subBass: 'Sub bass',
  pluckBass: 'Pluck bass',
  brightKeys: 'Bright keys',
  warmPad: 'Warm pad',
  lead: 'Lead',
  startNotes: 'Start from a pattern',
  soundFailed: 'The sound could not start.',
  soundOwn: 'Your own',
  today: 'Today',
  openTab: 'Open in another tab',
  openHere: 'Open here. Open another project first.',
  projectDeleted: '{} deleted.',
  nothingFound: 'Nothing found',
  noLoops: 'No loops yet',
  tempoIsGuess: 'The tempo is a guess. The audio plays at its own speed whichever you take.',
  tempoChoice: 'Tempo of the project',
  halfTempo: 'Half: {}',
  doubleTempo: 'Double: {}',
  guessedTempo: 'Guess: {}',
  otherTempo: 'Or: {}',
  fileFailed: 'That file could not be read.',
  mixNotBuilt: 'Mix is not built yet.',
  openElsewhere: 'This project is open in another tab. Changes here are not saved.',
  saveFailed: 'Changes could not be saved on this device.',
  openFailed: 'That project could not be opened.',
  demoName: 'Demo song',
  demoHint: 'Two songs, ready to mix by stem.',
  noVersions: 'No earlier version yet',
  noVersionsHint: 'One is kept as you work.',
  copyName: '{} (copy)',
  savedToDownloads: '{} is in your Downloads folder.',
  notProjectFile: 'That file is not a project saved from here.',
  freeUnused: 'Delete unused recordings ({} MB)',
  freeUnusedHow: 'Recordings that no project, Undo or earlier version still uses.',
  freeHistory: 'Forget Undo and earlier versions ({} MB)',
  freeHistoryHow: 'Also deletes recordings only they kept. This cannot be undone.',
  freeNothing: 'There is nothing to delete.',
  deleteForGood: 'Delete for good',
  missingList: 'Choose the file for each recording that is missing.',
  missingOf: '{}, take {}',
  keyNotFound: 'No key could be found in the first take.',
  keyIs: 'Found the key: {}.',
  mp3TurnedDown: 'The MP3 was turned down {} dB so its peaks stay under 0 dB.',
  mp3TurnedDownEach: 'Turned down so their peaks stay under 0 dB: {}.',
};

export const W = { ...LOCKED, ...PENDING };
export { fill };

export const KIT_WORDS = [W.roundKit, W.tightKit, W.dustyKit];
/** In the order of the instrument's presets. */
export const SOUND_WORDS = [
  W.roundBass,
  W.subBass,
  W.pluckBass,
  W.softKeys,
  W.brightKeys,
  W.warmPad,
  W.lead,
];
/** In the order of the pads (index 0 is the bottom left one). */
export const PAD_WORDS = [
  W.kick,
  W.snare,
  W.hat,
  W.openHat,
  W.clap,
  W.rim,
  W.lowTom,
  W.tom,
  W.ride,
  W.crash,
  W.shaker,
  W.cowbell,
  W.conga,
  W.block,
  W.tambourine,
  W.snapPad,
];
