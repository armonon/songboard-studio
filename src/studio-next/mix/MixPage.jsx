// Mix on its own, with a made-up song: what the pictures show and the Chrome checks use.
import { useState } from 'react';
import '../../fonts.css';
import '../mock/blocks.css';
import './mix.css';
import { MixApp } from './App.jsx';
import { RATE, demoSession, demoSources } from './demoSong.js';
import { Shell } from './Shell.jsx';
import { useOwnHistory } from './useStudio.js';

export default function MixPage() {
  const [song] = useState(() => ({ initial: demoSession(), sources: demoSources(16) }));
  const store = useOwnHistory(song.initial);
  const [page, setPage] = useState('mix');
  return (
    <MixApp
      store={store}
      sources={song.sources}
      sampleRate={RATE}
      Shell={Shell}
      page={page}
      onPage={setPage}
    />
  );
}
