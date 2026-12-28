// Make on its own, for the dev server, until the app's route takes it in:
// http://localhost:5173/src/studio-next/make/bench.html
// ?picture=<name> draws one of the approved pictures' states with no sound (pictures.js).
import { createRoot } from 'react-dom/client';
import { MakeScreen } from './MakeScreen.jsx';
import MakePage from './MakePage.jsx';
import { pictureProps } from './pictures.js';
import { renderProject, wavBytes } from './exportMake.js';
import { loadInstrumentModule } from '../instruments/instrumentHost.js';

// For the scripted run only.
const keepSound = (sound) => {
  window.sattariSound = sound;
};
const keepProject = (project) => {
  window.sattariProject = project;
};

// The screen has no Export of its own (Finish has it). Renders the
// project given and returns the WAV as base64.
window.sattariExport = async (project) => {
  const { x } = await loadInstrumentModule();
  const bytes = new Uint8Array(wavBytes(renderProject(x, project)));
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
};

const root = createRoot(document.getElementById('root'));
const picture = new URLSearchParams(location.search).get('picture');
if (picture) pictureProps(picture).then((props) => root.render(<MakeScreen {...props} />));
else root.render(<MakePage onSound={keepSound} onChange={keepProject} />);
