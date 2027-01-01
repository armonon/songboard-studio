// The live mixing pictures (brief E1). Drawn by tools/live-render.mjs into
// docs/web-daw/design/reference-live/, apart from the design lock's own pictures.
import { LiveAfter, LivePlay } from './LivePlay.jsx';

export const LIVE_SIZES = [
  { name: 'laptop', width: 1440, height: 900 },
  { name: 'small', width: 1024, height: 640 },
];

const state = (name) => ({ name: `live_${name}`, render: () => <LivePlay state={name} /> });

export const LIVE_SCENES = [
  state('empty'),
  state('loading'),
  state('apart'),
  state('in-time'),
  state('blending'),
  state('recording'),
  { name: 'live_after-the-set', render: () => <LiveAfter /> },
  state('unsteady'),
  state('stems'),
  state('next-song'),
  state('change-ask'),
  state('more'),
];
