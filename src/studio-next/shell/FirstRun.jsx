// Before a project is open: the three ways to start, and bringing a file in.
import { Header } from './Frame.jsx';
import { StartArt } from './art.jsx';
import { W } from './words.js';

export function FirstRun({
  host,
  onSing = host.onSing,
  onBeat,
  onOpen,
  notice,
  overlay,
  songsHint = W.startPlayHint,
}) {
  const tiles = [
    ['sing', W.startSing, W.startSingHint, onSing],
    ['beat', W.startBeat, W.startBeatHint, onBeat],
    ['songs', W.startPlay, songsHint, host.onSongs],
  ];
  return (
    <div className="sb">
      <div className="sb-frame" inert={overlay ? '' : undefined}>
        <Header fresh host={host} />
        {notice}
        <main className="sb-main">
          <div className="sb-first" data-scroll="y">
            <div className="sb-tiles">
              {tiles.map(([kind, title, hint, go]) => (
                <button type="button" key={kind} className="sb-tile" disabled={!go} onClick={go}>
                  <StartArt kind={kind} />
                  <span className="sb-tile-words">
                    <strong>{title}</strong>
                    <span>{hint}</span>
                  </span>
                </button>
              ))}
            </div>
            <div className="sb-first-more">
              <button
                type="button"
                className="sb-btn sb-btn-plain sb-big"
                disabled={!host.onBringIn}
                onClick={host.onBringIn}
              >
                {W.bringIn}
              </button>
              <button
                type="button"
                className="sb-btn sb-btn-plain sb-big"
                aria-haspopup="dialog"
                onClick={onOpen}
              >
                {W.openProject}
              </button>
            </div>
            <p className="sb-first-drop">{W.dropAnywhere}</p>
            <p className="sb-first-free">{W.freeLine}</p>
            {import.meta.env.VITE_STUDIO_BETA && (
              <p className="sb-first-drop">
                {W.betaLine}{' '}
                <a href="/about" target="_blank" rel="noopener">
                  {W.aboutLink}
                </a>
              </p>
            )}
          </div>
        </main>
      </div>
      {overlay}
    </div>
  );
}
