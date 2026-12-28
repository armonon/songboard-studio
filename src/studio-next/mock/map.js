// The map of the web DAW as data. docs/web-daw/design/MAP.md draws it.
// The first screen is the place the app opens on (Record, until the owner says
// otherwise). `laptop` and `phone` are the shortest list of presses from that
// first screen. Nothing may need more than two.
import { W } from './words.js';

export const FIRST_SCREEN = 'record';
export const MAX_DEPTH = 2;

// kind: place (a header tab), mode (an existing Songboard screen on the same
// project), page (covers the place, one way back), drawer, fold (opens inside
// its parent and is not a step deeper).
export const MAP = [
  { id: 'record', kind: 'place', word: W.placeRecord, laptop: [], phone: [] },
  { id: 'make', kind: 'place', word: W.placeMake, laptop: [W.placeMake], phone: [W.placeMake] },
  { id: 'mix', kind: 'place', word: W.placeMix, laptop: [W.placeMix], phone: [W.placeMix] },
  { id: 'play', kind: 'mode', word: W.modePlay, laptop: [W.modePlay], phone: [W.more, W.modePlay] },
  {
    id: 'arrange',
    kind: 'mode',
    word: W.modeArrange,
    laptop: [W.modeArrange],
    phone: [W.more, W.modeArrange],
  },
  // On a phone the Library is a tab in the strip under the bar.
  { id: 'library', kind: 'drawer', word: W.library, laptop: [W.library], phone: [W.library] },
  {
    id: 'settings',
    kind: 'page',
    word: W.settings,
    laptop: [W.settings],
    phone: [W.more, W.settings],
  },
  {
    id: 'timing-check',
    kind: 'page',
    parent: 'record',
    word: W.timingCheck,
    laptop: [W.timingCheck],
    phone: [W.timingCheck],
  },
  {
    id: 'chop',
    kind: 'page',
    parent: 'make',
    word: W.chop,
    laptop: [W.placeMake, W.chop],
    phone: [W.placeMake, W.chop],
  },
  {
    id: 'finish',
    kind: 'page',
    parent: 'mix',
    word: W.finish,
    laptop: [W.placeMix, W.finish],
    phone: [W.placeMix, W.finish],
  },
  {
    id: 'bring-in',
    kind: 'page',
    parent: 'library',
    word: W.bringIn,
    laptop: [W.library, W.bringIn],
    phone: [W.library, W.bringIn],
  },
  // Folds: inside their parent, never a new page.
  { id: 'takes', kind: 'fold', parent: 'record', word: W.takes, laptop: [], phone: [] },
  { id: 'notes', kind: 'fold', parent: 'record', word: W.notes, laptop: [], phone: [] },
  { id: 'tuner', kind: 'fold', parent: 'record', word: W.tuner, laptop: [], phone: [] },
  {
    id: 'chain',
    kind: 'fold',
    parent: 'mix',
    word: W.chain,
    laptop: [W.placeMix],
    phone: [W.placeMix],
  },
  {
    id: 'mix-help',
    kind: 'fold',
    parent: 'mix',
    word: W.mixHelp,
    laptop: [W.placeMix, W.mixHelp],
    phone: [W.placeMix, W.mixHelp],
  },
];

export function mapNode(id) {
  return MAP.find((node) => node.id === id);
}
