// The header and the black bar around Mix and Finish. Places and controls that belong to
// other parts of the app are shown as the pictures draw them, outlined where they cannot act.
import { W, fill } from '../mock/words.js';
import { barPosition } from './format.js';
import { Button, Caret, Choice, Data, Icon, Switch, Tabs, cx } from './ui.jsx';

function Header({ studio }) {
  const { base, edit } = studio;
  const tempo = (to) =>
    edit((s) => {
      s.tempo = Math.max(40, Math.min(240, Math.round(to)));
    }, 'tempo');
  const taps = (Header.taps ??= []);
  const tap = () => {
    const now = performance.now();
    if (taps.length && now - taps.at(-1) > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length >= 4) tempo((60000 * (taps.length - 1)) / (now - taps[0]));
  };
  return (
    <header className="sb-header">
      <span className="sb-app">{W.appName}</span>
      <nav className="sb-nav" aria-label={W.places}>
        <Tabs
          spoken={W.places}
          className="sb-places"
          chosen="mix"
          items={[
            { text: W.placeRecord, value: 'record', off: true },
            { text: W.placeMake, value: 'make', off: true },
            { text: W.placeMix, value: 'mix' },
          ]}
        />
        <Tabs
          spoken={W.modes}
          className="sb-modes"
          items={[
            { text: W.modePlay, value: 'play', off: true },
            { text: W.modeArrange, value: 'arrange', off: true },
          ]}
        />
      </nav>
      <Button className="sb-library" off>
        {W.library}
      </Button>
      <button
        type="button"
        className="sb-btn sb-btn-clear sb-projectbtn"
        disabled
        aria-label={fill(W.projectNamed, base.title)}
      >
        <span className="sb-project-name">
          <Data>{base.title}</Data>
          <Caret />
        </span>
        <small>{W.savedHere}</small>
      </button>
      <div className="sb-tempo" role="group" aria-label={W.tempo}>
        <Button className="sb-nudge" spoken={W.tempoDown} onClick={() => tempo(base.tempo - 1)}>
          −
        </Button>
        <span className="sb-read" role="status" aria-label={fill(W.tempoValue, base.tempo)}>
          <small>{W.tempo}</small>
          <strong>{base.tempo}</strong>
        </span>
        <Button className="sb-nudge" spoken={W.tempoUp} onClick={() => tempo(base.tempo + 1)}>
          +
        </Button>
        <Button className="sb-tap" onClick={tap}>
          {W.tapTempo}
        </Button>
      </div>
      <button
        type="button"
        className="sb-btn sb-btn-clear sb-read sb-keyread"
        disabled
        aria-label={base.key ? fill(W.keyValue, base.key) : W.keyNone}
      >
        <small>{W.key}</small>
        <strong>{base.key || W.none}</strong>
      </button>
      <Button className="sb-settings" off>
        {W.settings}
      </Button>
    </header>
  );
}

function ActionBar({ studio, transport = 'full', status, line, progress, next }) {
  const full = transport === 'full';
  const { playing } = studio;
  return (
    <footer className={cx('sb-bar', `is-${transport}`)}>
      <div className="sb-status" role="status">
        <strong>{status}</strong>
        {line && <span>{line}</span>}
        {progress != null && (
          <div className="sb-progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>
      <div className="sb-transport" role="group" aria-label={W.transport}>
        {full && (
          <Button tone="bar" className="sb-undo" off={!studio.canUndo} onClick={studio.undo}>
            {W.undo}
          </Button>
        )}
        {full && (
          <Button tone="bar" className="sb-redo" off={!studio.canRedo} onClick={studio.redo}>
            {W.redo}
          </Button>
        )}
        <Button
          tone="bar"
          className="sb-iconbtn sb-tostart"
          spoken={W.toStart}
          onClick={studio.toStart}
        >
          <Icon name="start" />
        </Button>
        <Button
          tone="bar"
          className="sb-iconbtn sb-play"
          spoken={playing ? W.pause : W.play}
          onClick={playing ? studio.stop : studio.play}
        >
          <Icon name={playing ? 'pause' : 'play'} />
        </Button>
        {full && (
          <Button tone="record" className="sb-record" off>
            <span className="sb-dot" aria-hidden="true" />
            <span>{W.record}</span>
          </Button>
        )}
        <div className="sb-position">
          <strong>{barPosition(studio.frame, studio.sampleRate, studio.base.tempo)}</strong>
          <small>{W.bar}</small>
        </div>
        {full && (
          <Switch tone="bar" className="sb-click" off>
            {W.click}
          </Switch>
        )}
        {full && (
          <Choice tone="bar" className="sb-countin" off>
            {fill(W.countIn, W.oneBar)}
          </Choice>
        )}
        {full && (
          <Switch tone="bar" className="sb-loop" on={studio.loop} onChange={studio.setLoop}>
            {W.loop}
          </Switch>
        )}
        {next}
      </div>
    </footer>
  );
}

export function Shell({ studio, bar, over, children }) {
  return (
    <div className="sb">
      <div className="sb-frame" inert={over ? '' : undefined}>
        <Header studio={studio} />
        {studio.trouble && (
          <div role="alert" className="sb-notice sb-notice-trouble">
            <p data-made-up="">{studio.trouble}</p>
            <Button onClick={() => studio.setTrouble(null)}>{W.close}</Button>
          </div>
        )}
        <main className="sb-main">{children}</main>
        <ActionBar studio={studio} {...bar} />
      </div>
      {over}
    </div>
  );
}
