// Mix and its Finish page, over one mix. Who uses it gives it the mix and its history
// (`store`), the tracks' sound, the frame around the screens and which page is open.
import { FinishPage } from '../export/FinishPage.jsx';
import { MixScreen } from './MixScreen.jsx';
import { useStudio } from './useStudio.js';

export function MixApp({ store, sources, sampleRate, looped, Shell, page, onPage }) {
  const studio = useStudio({ store, sources, sampleRate, looped });
  const framed = { ...studio, Shell };
  return page === 'finish' ? (
    <FinishPage studio={framed} onBack={() => onPage('mix')} />
  ) : (
    <MixScreen studio={framed} onFinish={() => onPage('finish')} />
  );
}
