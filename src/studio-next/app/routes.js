// The studio build's pages: path to the existing page module. Nothing else in src/pages or the
// shop is reachable from here; scripts/gates-web/bundle-report.mjs proves it on the built files.
export const HOME = '/studio';
export const STUDIO_ROUTES = {
  '/studio': () => import('../../pages/SattariStudioPage.jsx'),
  '/studio/split': () => import('../../labs/split/SplitPage.jsx'),
  '/studio/keybpm': () => import('../../labs/keybpm/KeyBpmPage.jsx'),
  '/studio/vox': () => import('../../labs/vox/VoxPage.jsx'),
  '/studio/canvas': () => import('../../labs/canvas/CanvasPage.jsx'),
  '/studio/pocket': () => import('../../labs/pocket/PocketPage.jsx'),
  '/studio/lyric': () => import('../../labs/lyric/LyricPage.jsx'),
  '/studio/clean': () => import('../../labs/clean/CleanPage.jsx'),
  '/studio/bench': () => import('../../studio-dsp/BenchPage.jsx'),
  '/studio/bench/engine': () => import('../engine/EngineBenchPage.jsx'),
  '/studio/bench/instruments': () => import('../instruments/InstrumentsBenchPage.jsx'),
  // The new studio: one page for all its places, so moving between them keeps undo and sound.
  '/studio/next/*': () => import('../shell/NextApp.jsx'),
};

// Links inside studio pages that lead to pages only the main site has.
export const REDIRECTS = {
  '/stem-separator': '/studio/split',
};
