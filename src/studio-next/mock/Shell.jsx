// The frame every screen sits in: the header, a line for trouble that will not
// go away by itself, the screen, and the black action bar along the bottom edge.
// On a phone the places move to a tab strip under the bar, in thumb reach.
import { W, fill } from './words.js';
import { project } from './data.js';
import { Button, Choice, Data, Icon, Switch, Tabs, cx } from './ui.jsx';

const PLACE_WORD = { record: W.placeRecord, make: W.placeMake, mix: W.placeMix };

// fresh: no project is open yet, so there are no places, no project and no tempo.
// keyName: the project's key, or null when none has been found or set.
function Header({ place, mode, fresh, keyName }) {
  return (
    <header className={cx('sb-header', fresh && 'is-fresh')}>
      <span className="sb-app">{W.appName}</span>
      {!fresh && (
        <nav className="sb-nav" aria-label={W.places}>
          <Tabs
            spoken={W.places}
            className="sb-places"
            items={[W.placeRecord, W.placeMake, W.placeMix]}
            chosen={PLACE_WORD[place]}
          />
          <Tabs
            spoken={W.modes}
            className="sb-modes"
            items={[W.modePlay, W.modeArrange]}
            chosen={mode}
          />
        </nav>
      )}
      <Button className="sb-library">{W.library}</Button>
      {!fresh && (
        <button
          type="button"
          className="sb-btn sb-btn-plain sb-more"
          aria-haspopup="menu"
          data-anchor="more"
        >
          {W.more}
        </button>
      )}
      {!fresh && (
        <button
          type="button"
          className="sb-btn sb-btn-clear sb-projectbtn"
          aria-haspopup="menu"
          aria-label={fill(W.projectNamed, project.name)}
          data-anchor="project"
        >
          <span className="sb-project-name">
            <Data>{project.name}</Data>
            <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
              <path d="M0 0h10L5 6z" />
            </svg>
          </span>
          <small>{W.savedHere}</small>
        </button>
      )}
      {!fresh && (
        <div className="sb-tempo" role="group" aria-label={W.tempo}>
          <Button className="sb-nudge" spoken={W.tempoDown}>
            −
          </Button>
          <button
            type="button"
            className="sb-btn sb-btn-clear sb-read"
            aria-label={fill(W.tempoValue, project.tempo)}
          >
            <small>{W.tempo}</small>
            <strong>{project.tempo}</strong>
          </button>
          <Button className="sb-nudge" spoken={W.tempoUp}>
            +
          </Button>
          <Button className="sb-tap">{W.tapTempo}</Button>
        </div>
      )}
      {!fresh && (
        <button
          type="button"
          className="sb-btn sb-btn-clear sb-read sb-keyread"
          aria-haspopup="listbox"
          aria-label={keyName ? fill(W.keyValue, keyName) : W.keyNone}
          data-anchor="key"
        >
          <small>{W.key}</small>
          <strong>{keyName || W.none}</strong>
        </button>
      )}
      <Button className="sb-settings">{W.settings}</Button>
    </header>
  );
}

// transport: full (play, Record and the rest), recording (Stop recording and
// Click: controls that cannot act while recording are not shown), listen (play
// only), none (nothing to play). `next` is the screen's next step when it is not
// Record: on the black bar the next step is the white button. A screen with no
// transport and no next step has no bar at all.
// `line` is one short true thing the screen does not already say.
function ActionBar({
  transport = 'full',
  status,
  line,
  position = '1.1',
  click = true,
  loop = false,
  range,
  progress,
  next,
  recordOff = false,
  playing = false,
  edits = false,
  linePhone,
  stopWord,
}) {
  if (transport === 'none' && !next) return null;
  const recording = transport === 'recording';
  const full = transport === 'full';
  return (
    <footer
      className={cx('sb-bar', `is-${transport}`, edits && 'is-edits')}
      data-playing={playing ? '' : undefined}
    >
      <div className="sb-status" role="status">
        <strong>{status}</strong>
        {line && <span>{line}</span>}
        {linePhone && <span className="sb-only-phone sb-linephone">{linePhone}</span>}
        {progress != null && (
          <div className="sb-progress" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>
      <div className="sb-transport" role="group" aria-label={W.transport}>
        {(full || edits) && (
          <Button tone="bar" className="sb-undo">
            {W.undo}
          </Button>
        )}
        {(full || edits) && (
          <Button tone="bar" className="sb-redo">
            {W.redo}
          </Button>
        )}
        {(full || transport === 'listen') && (
          <Button tone="bar" className="sb-iconbtn sb-tostart" spoken={W.toStart}>
            <Icon name="start" />
          </Button>
        )}
        {(full || transport === 'listen') && (
          <Button
            tone="bar"
            className={cx('sb-iconbtn sb-play', playing && 'is-playing')}
            spoken={playing ? W.pause : W.play}
          >
            <Icon name={playing ? 'pause' : 'play'} />
          </Button>
        )}
        {(full || recording) && (
          <Button
            tone="record"
            off={recordOff}
            className={cx('sb-record', recording && 'is-recording')}
          >
            <span className="sb-dot" aria-hidden="true" />
            <span>{recording ? stopWord || W.stopRecording : W.record}</span>
          </Button>
        )}
        {transport !== 'none' && (
          <div className="sb-position">
            <strong>{position}</strong>
            <small>{W.bar}</small>
          </div>
        )}
        {(full || recording) && (
          <Switch tone="bar" on={click} className="sb-click">
            {W.click}
          </Switch>
        )}
        {full && (
          <Choice tone="bar" className="sb-countin" anchor="count-in">
            {fill(W.countIn, W.oneBar)}
          </Choice>
        )}
        {full && (
          <Switch tone="bar" on={loop} className="sb-loop">
            {range ? fill(W.barsRange, range[0], range[1]) : W.loop}
          </Switch>
        )}
        {next}
      </div>
    </footer>
  );
}

// The next step of a page, on the bar.
export function Next({ children, off, plain }) {
  return (
    <Button tone={plain ? 'bar' : 'next'} off={off} className="sb-next">
      {children}
    </Button>
  );
}

// Phone only: the places in thumb reach, with the Library and More.
function TabStrip({ place, mode, moreLit }) {
  return (
    <nav className="sb-tabstrip" aria-label={W.places}>
      <Tabs
        spoken={W.places}
        tone="strip"
        items={[W.placeRecord, W.placeMake, W.placeMix]}
        chosen={PLACE_WORD[place]}
      />
      <Button tone="strip">{W.library}</Button>
      <button
        type="button"
        className={cx('sb-btn sb-btn-strip', (mode || moreLit) && 'is-chosen')}
        aria-haspopup="menu"
        aria-current={mode || moreLit ? 'page' : undefined}
        data-anchor="more"
      >
        {W.more}
      </button>
    </nav>
  );
}

// `over`: a drawer, a box or an open menu over the screen. What is under it
// cannot be used until it closes.
export function Shell({
  place,
  mode,
  moreLit,
  notice,
  bar,
  over,
  fresh,
  keyName = project.key,
  children,
}) {
  return (
    <div className="sb">
      <div className="sb-frame" inert={over ? '' : undefined}>
        <Header place={place} mode={mode} fresh={fresh} keyName={keyName} />
        {notice}
        <main className="sb-main">{children}</main>
        <ActionBar {...bar} />
        {!fresh && <TabStrip place={place} mode={mode} moreLit={moreLit} />}
      </div>
      {over}
    </div>
  );
}
