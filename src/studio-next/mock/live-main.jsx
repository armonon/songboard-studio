// Draws one live mixing picture, chosen by ?scene=.
import { createRoot } from 'react-dom/client';
import '../../fonts.css';
import './blocks.css';
import './live.css';
import { LIVE_SCENES } from './live-scenes.jsx';

const name = new URLSearchParams(location.search).get('scene');
const found = LIVE_SCENES.find((item) => item.name === name) || LIVE_SCENES[0];
createRoot(document.getElementById('root')).render(found.render());
document.fonts.ready.then(() =>
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      document.documentElement.dataset.settled = 'yes';
    })
  )
);
