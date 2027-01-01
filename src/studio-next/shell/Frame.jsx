// The frame every screen sits in, as the design lock draws it: header, then (in the screen)
// notice and content, the action bar, and on a narrow screen the tab strip. `host` gives the
// handlers; what has none is outlined and does nothing.
import { Button, Choice, Data, Icon, Switch, Tabs, cx } from './ui.jsx';
import { W, fill } from './words.js';

const PLACE_WORD = { record: W.placeRecord, make: W.placeMake, mix: W.placeMix };

/** `fresh`: no project is open, so there are no places, no project and no tempo. */
export function Header({
  place: here,
  mode, // W.modePlay or W.modeArrange when one of those is shown instead of a place
  fresh,
  name,
  tempo,
  keyName,
  host,
  onTempo,
  onTap,
  onKeyMenu,
}) {
  const place = (word, go) => ({ key: word, label: word, go });
  const places = [
    place(W.placeRecord, host.onRecordPlace),
    place(W.placeMake, host.onMakePlace),
    place(W.placeMix, host.onMix),
  ];
  const modes = [place(W.modePlay, host.onPlayMode), place(W.modeArrange, host.onArrange)];
  const nav = (items, spoken, className, chosen) => (
    <div role="tablist" aria-label={spoken} className={cx('sb-tabs', className)}>
      {items.map((item) => (
        <button
          type="button"
          role="tab"
          key={item.key}
          aria-selected={item.key === chosen}
          disabled={item.key !== chosen && !item.go}
          className={cx('sb-btn sb-btn-plain', item.key === chosen && 'is-chosen')}
          onClick={item.go}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
  return (
    <header className={cx('sb-header', fresh && 'is-fresh')}>
      <span className="sb-app">{W.appName}</span>
      {!fresh && (
        <nav className="sb-nav" aria-label={W.places}>
          {nav(places, W.places, 'sb-places', PLACE_WORD[here])}
          {nav(modes, W.modes, 'sb-modes', mode)}
        </nav>
      )}
      <Button className="sb-library" onClick={host.onLibrary}>
        {W.library}
      </Button>
      {!fresh && (
        <>
          <Button className="sb-more" onClick={host.onMore}>
            {W.more}
          </Button>
          <button
            type="button"
            className="sb-btn sb-btn-clear sb-projectbtn"
            aria-haspopup="menu"
            aria-label={fill(W.projectNamed, name)}
            disabled={!host.onProject}
            onClick={(event) => host.onProject(event.currentTarget)}
          >
            <span className="sb-project-name">
              <Data>{name}</Data>
              <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
                <path d="M0 0h10L5 6z" />
              </svg>
            </span>
            {host.saved && <small>{W.savedHere}</small>}
          </button>
          <div className="sb-tempo" role="group" aria-label={W.tempo}>
            <Button className="sb-nudge" spoken={W.tempoDown} onClick={() => onTempo(tempo - 1)}>
              −
            </Button>
            <button
              type="button"
              className="sb-btn sb-btn-clear sb-read"
              aria-label={fill(W.tempoValue, +tempo.toFixed(1))}
              onClick={onTap}
            >
              <small>{W.tempo}</small>
              <strong>{+tempo.toFixed(1)}</strong>
            </button>
            <Button className="sb-nudge" spoken={W.tempoUp} onClick={() => onTempo(tempo + 1)}>
              +
            </Button>
            <Button className="sb-tap" onClick={onTap}>
              {W.tapTempo}
            </Button>
          </div>
          <button
            type="button"
            className="sb-btn sb-btn-clear sb-read sb-keyread"
            aria-haspopup="listbox"
            aria-label={fill(W.keyValue, keyName)}
            disabled={!onKeyMenu}
            onClick={(event) => onKeyMenu?.(event.currentTarget)}
          >
            <small>{W.key}</small>
            <strong>{keyName}</strong>
          </button>
        </>
      )}
      <Button className="sb-settings" onClick={host.onSettings}>
        {W.settings}
      </Button>
    </header>
  );
}

/**
 * transport: 'full', 'recording', 'listen' or 'history' (nothing to play: Undo and Redo).
 * `edits`: the screen changes the song while it only listens (Arrange), so Undo and Redo too.
 */
export function ActionBar(props) {
  const { transport = 'full', status, line, position, click, loop, countIn, next, edits } = props;
  const recording = transport === 'recording';
  const full = transport === 'full';
  const history = transport === 'history';
  const playable = full || transport === 'listen';
  return (
    <footer className={cx('sb-bar', `is-${transport}`, edits && 'is-edits')}>
      <div className="sb-status" role="status">
        <strong>{status}</strong>
        {line && <span>{line}</span>}
        {props.progress != null && (
          <div className="sb-progress" aria-hidden="true">
            <span style={{ width: `${props.progress}%` }} />
          </div>
        )}
      </div>
      <div className="sb-transport" role="group" aria-label={W.transport}>
        {(full || history || edits) && (
          <Button tone="bar" className="sb-undo" off={!props.canUndo} onClick={props.onUndo}>
            {W.undo}
          </Button>
        )}
        {(full || history || edits) && (
          <Button tone="bar" className="sb-redo" off={!props.canRedo} onClick={props.onRedo}>
            {W.redo}
          </Button>
        )}
        {playable && (
          <Button
            tone="bar"
            className="sb-iconbtn sb-tostart"
            spoken={W.toStart}
            onClick={props.onStart}
          >
            <Icon name="start" />
          </Button>
        )}
        {playable && (
          <Button
            tone="bar"
            className="sb-iconbtn sb-play"
            spoken={props.playing ? W.pause : W.play}
            onClick={props.onPlay}
          >
            <Icon name={props.playing ? 'pause' : 'play'} />
          </Button>
        )}
        {(full || recording) && (
          <Button
            tone="record"
            className={cx('sb-record', recording && 'is-recording')}
            onClick={props.onRecord}
          >
            <span className="sb-dot" aria-hidden="true" />
            <span>{recording ? W.stopRecording : W.record}</span>
          </Button>
        )}
        {!history && transport !== 'none' && (
          <div className="sb-position">
            <strong>{position}</strong>
            <small>{W.bar}</small>
          </div>
        )}
        {(full || recording) && (
          <Switch tone="bar" on={click} className="sb-click" onChange={props.onClick}>
            {W.click}
          </Switch>
        )}
        {full && (
          <Choice tone="bar" className="sb-countin" onOpen={props.onCountIn}>
            {countIn}
          </Choice>
        )}
        {full && (
          <Switch tone="bar" on={loop} className="sb-loop" onChange={props.onLoop}>
            {props.range ? fill(W.barsRange, ...props.range) : W.loop}
          </Switch>
        )}
        {next}
      </div>
    </footer>
  );
}

export function TabStrip({ place, host }) {
  const go = [host.onRecordPlace, host.onMakePlace, host.onMix];
  const items = [W.placeRecord, W.placeMake, W.placeMix].map((w) => ({ key: w, label: w }));
  return (
    <nav className="sb-tabstrip" aria-label={W.places}>
      <Tabs
        spoken={W.places}
        tone="strip"
        items={items}
        chosen={PLACE_WORD[place]}
        onChoose={(key) => go[items.findIndex((item) => item.key === key)]?.()}
      />
      <Button tone="strip" onClick={host.onLibrary}>
        {W.library}
      </Button>
      <Button tone="strip" onClick={host.onMore}>
        {W.more}
      </Button>
    </nav>
  );
}
