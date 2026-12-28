// Record: the tracks of the song bar by bar, and under them the chosen track's
// panel (its input, what the singer hears, its takes).
import { W, fill } from './words.js';
import { devices, manyTakes, project, scaleRows, sungNotes, takes, tracks } from './data.js';
import { Shell } from './Shell.jsx';
import {
  Button,
  Caret,
  Choice,
  Data,
  Fader,
  Icon,
  Meter,
  Notice,
  Pointer,
  Sized,
  Switch,
  Wave,
  cx,
} from './ui.jsx';

const BARS = project.bars;
const at = (bar) => `${((bar - 1) / BARS) * 100}%`;
const span = (from, to) => `${((to - from) / BARS) * 100}%`;

// show: all (every track) or one (a new project: only the track being sung).
// firstBlock: the one take of a new project, bars 1 to 4.
export function Tracks({
  chosen,
  show,
  recordingTo,
  playhead,
  range,
  missing,
  loading,
  firstBlock,
  children,
}) {
  const rows = show === 'one' ? tracks.filter((track) => track.id === chosen) : tracks;
  return (
    <section className="sb-tracks" aria-label={W.tracks}>
      <div className="sb-lanes">
        <div className="sb-ruler" aria-hidden="true">
          {Array.from({ length: BARS }, (_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
        <ul className="sb-tracklist">
          {rows.map((track) => {
            const isChosen = track.id === chosen;
            const empty = show === 'one' || loading;
            const blocks = empty
              ? firstBlock
                ? [{ from: 1, to: 5, seed: 13 }]
                : []
              : track.blocks;
            return (
              <li
                key={track.id}
                className={cx('sb-track', `stem-${track.stem}`, isChosen && 'is-chosen')}
              >
                <div className="sb-track-head">
                  <button
                    type="button"
                    className="sb-btn sb-btn-clear sb-track-name"
                    aria-pressed={isChosen}
                    aria-label={fill(W.trackNamed, track.name, track.kind)}
                  >
                    <span className="sb-chip" aria-hidden="true" />
                    <span className="sb-track-words">
                      <Data>{track.name}</Data>
                      <small>{track.kind}</small>
                    </span>
                  </button>
                  <Switch className="sb-small sb-mute" spoken={fill(W.muteOf, track.name)}>
                    {W.mute}
                  </Switch>
                  <Switch className="sb-small sb-solo" spoken={fill(W.soloOf, track.name)}>
                    {W.solo}
                  </Switch>
                </div>
                <div className="sb-lane">
                  {blocks.map((block) => {
                    const gone = missing && track.id === 'guitar';
                    return (
                      <div
                        key={block.from}
                        role="img"
                        aria-label={fill(W.takeOnTrack, track.name, block.from, block.to - 1)}
                        className={cx('sb-block', gone && 'is-missing')}
                        style={{ left: at(block.from), width: span(block.from, block.to) }}
                      >
                        {gone ? (
                          <span className="sb-block-word">{W.missingBlock}</span>
                        ) : (
                          <Wave
                            seed={block.seed}
                            count={(block.to - block.from) * 10}
                            quiet={block.quiet}
                          />
                        )}
                      </div>
                    );
                  })}
                  {isChosen && recordingTo && (
                    <div
                      className="sb-block is-recording"
                      style={{
                        left: at(recordingTo[0]),
                        width: span(recordingTo[0], recordingTo[1]),
                      }}
                    >
                      <Wave seed={91} count={Math.round((recordingTo[1] - recordingTo[0]) * 10)} />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="sb-lanes-over" aria-hidden="true">
          {range && (
            <span
              className="sb-range"
              style={{ left: at(range[0]), width: span(range[0], range[1] + 1) }}
            />
          )}
          {playhead && <span className="sb-playhead" style={{ left: at(playhead) }} />}
        </div>
      </div>
      {!loading && (
        <div className="sb-track-add">
          <Button spoken={W.addTrackSpoken} anchor="track-kind">
            {W.addTrack}
          </Button>
          <Button>{W.addMusic}</Button>
          {show === 'one' && <Button>{W.makeBeat}</Button>}
          {show === 'one' && <p>{W.singOver}</p>}
        </div>
      )}
      {children}
    </section>
  );
}

// What the microphone and the way you listen mean for recording. It states what
// the browser found; it never asks a question before the first sound.
export function ListeningCard({ kind, guitar }) {
  const out = { bluetooth: devices.bluetooth, quick: devices.wired }[kind] || devices.speakers;
  const input = guitar ? fill(W.input, devices.interface) : fill(W.microphone, devices.mic);
  return (
    <div
      className={cx(
        'sb-card sb-listencard',
        (kind === 'bluetooth' || kind === 'late') && 'is-warn',
        kind === 'quick' && 'is-fine'
      )}
      data-not-ready={kind === 'bluetooth' ? '' : undefined}
    >
      <Choice className="sb-device">{input}</Choice>
      <Choice className="sb-device">{fill(W.listeningOn, out)}</Choice>
      {kind === 'speakers' && <p className="sb-warn">{W.speakersWarning}</p>}
      {kind === 'speakers' && <p>{W.notMeasuredYet}</p>}
      {kind === 'quick' && <p>{fill(W.takesMoved, 18)}</p>}
      {kind === 'late' && <p className="sb-warn sb-strong">{fill(W.lateTitle, 47)}</p>}
      {kind === 'late' && <p>{W.lateHow}</p>}
      {kind === 'bluetooth' && <p className="sb-warn sb-strong">{W.bluetoothTitle}</p>}
      {kind === 'bluetooth' && <p>{W.bluetoothHow}</p>}
      <div className="sb-row">
        {kind === 'bluetooth' && <Button tone="ink">{W.useSpeakers}</Button>}
        <Button>{W.timingCheck}</Button>
      </div>
    </div>
  );
}

// The singer's own mix. It changes what is heard while recording and nothing
// in the song. With Hear myself off, the controls for "me" are not shown.
export function HearCard({ hear }) {
  const level = (label, value) => (
    <Fader
      label={label}
      spoken={fill(W.levelOf, label)}
      value={value}
      text={fill(W.percent, value)}
    />
  );
  return (
    <div className="sb-card sb-hearcard" role="group" aria-label={W.whatIHear}>
      <p className="sb-strong">{W.whatIHear}</p>
      {hear && level(W.hearMe, 80)}
      {level(W.hearMusic, 60)}
      {level(W.click, 50)}
      <div className="sb-row">
        {hear && <Switch on>{W.hearReverb}</Switch>}
        <Switch>{W.countInOnly}</Switch>
      </div>
      {!hear && <p>{W.hearMyselfHint}</p>}
    </div>
  );
}

// The input, large: what came in just now, the level with the loudest moment
// held, and three words under it. The one that is true now is in ink.
function InputBlock({ level, hold, over = false, quiet = false, silent = false }) {
  return (
    <div className="sb-input">
      <div className="sb-input-wave" aria-hidden="true">
        <Wave seed={47} count={90} quiet={silent ? [[0, 1]] : [[0.3, 0.38]]} />
      </div>
      <Meter
        className="sb-bigmeter"
        upright={false}
        spoken={W.inputLevel}
        value={level}
        hold={hold}
        over={over}
      />
      <div className="sb-input-scale" aria-hidden="true">
        <span className={cx(quiet && 'is-true')}>{W.tooQuiet}</span>
        <span className={cx(!quiet && !over && !silent && 'is-true')}>{W.goodLevel}</span>
        <span className={cx(over && 'is-true')}>{W.tooLoud}</span>
      </div>
    </div>
  );
}

function PanelHead({ track, state, hear, fold, autoPitch, apLine, big, hearBtn }) {
  const voice = track.kind === W.voice;
  const dead =
    state === 'asking' || state === 'blocked' || state === 'noinput' || state === 'loading';
  const busy = state === 'counting' || state === 'recording' || state === 'tooloud';
  const hasTakes = state === 'aftertake';
  return (
    <div className="sb-panel-head">
      <h2>
        <button
          type="button"
          className="sb-btn sb-btn-clear sb-trackmenu"
          aria-haspopup="menu"
          aria-label={fill(W.trackMenu, track.name)}
          data-anchor="track"
        >
          <Data>{track.name}</Data>
          <Caret />
        </button>
      </h2>
      {!big && (
        <Meter
          className="sb-inmeter"
          upright={false}
          spoken={W.inputLevel}
          value={dead ? 0 : 0.38}
          hold={dead ? 0 : 0.55}
        />
      )}
      {hearBtn && (
        <Choice className="sb-only-phone sb-hearbtn" anchor="hear">
          {W.whatIHear}
        </Choice>
      )}
      <Switch className="sb-only-phone" spoken={fill(W.muteOf, track.name)}>
        {W.mute}
      </Switch>
      <Switch className="sb-only-phone sb-headsolo" spoken={fill(W.soloOf, track.name)}>
        {W.solo}
      </Switch>
      <Switch on={hear} off={dead} className="sb-hear">
        {W.hearMyself}
      </Switch>
      {busy ? (
        <span className="sb-soundword">{fill(W.sound, track.sound)}</span>
      ) : (
        <Choice
          off={dead}
          spoken={fill(W.soundSpoken, track.name, track.sound)}
          className="sb-soundbox"
          anchor="sound"
        >
          <span className="sb-not-phone">{fill(W.sound, track.sound)}</span>
          <span className="sb-only-phone">{track.sound}</span>
        </Choice>
      )}
      {voice && (
        <Switch on={autoPitch} off={dead} className="sb-ap">
          {W.autoPitch}
        </Switch>
      )}
      {voice && apLine && <span className="sb-ap-line">{apLine}</span>}
      <span className="sb-spacer" />
      {hasTakes && <Button>{W.takes}</Button>}
      {(fold === 'takes' || hasTakes) && <Button className="sb-shed">{W.notes}</Button>}
      {fold === 'takes' && <Button>{W.hideTakes}</Button>}
      {fold === 'notes' && <Switch className="sb-only-phone">{W.hearWithout}</Switch>}
      {fold === 'notes' && <Button>{W.hideNotes}</Button>}
      {fold === 'tuner' && <Button>{W.hideTuner}</Button>}
      {!voice && fold !== 'tuner' && <Button>{W.tuner}</Button>}
    </div>
  );
}

function Hint({ title, children }) {
  return (
    <div className="sb-hint">
      <p className="sb-hint-title">{title}</p>
      {children}
    </div>
  );
}

// Takes of one stretch of the song, cut into parts. A take is one row; a redo
// covers only the part that was redone. "Your pick" is what plays: tap a part
// in a take to use it there, drag an edge to move where a part starts.
function TakesFold({ set = takes }) {
  const { edges, rows, pick, chosenPart } = set;
  const parts = edges.length - 1;
  const cols = {
    gridTemplateColumns: edges
      .slice(1)
      .map((edge, i) => `${edge - edges[i]}fr`)
      .join(' '),
  };
  const bars = (i) => [edges[i], edges[i + 1] - 1];
  const whole = edges[parts] - edges[0];
  return (
    <div className="sb-takes">
      <div className="sb-takes-main">
        <div className="sb-takes-rows" data-scroll="list">
          {set.earlier && (
            <Button className="sb-earlier">{fill(W.earlierTakes, set.earlier)}</Button>
          )}
          {rows.map((row) => (
            <div key={row.n} className={cx('sb-take', row.renaming && 'is-renaming')}>
              {row.renaming ? (
                <input
                  type="text"
                  className="sb-take-field"
                  aria-label={fill(W.takeName, row.n)}
                  defaultValue={row.renaming}
                  data-made-up=""
                />
              ) : (
                <button
                  type="button"
                  className="sb-btn sb-btn-clear sb-take-name"
                  aria-label={fill(W.renameTake, row.n)}
                >
                  {fill(W.takeN, row.n)}
                </button>
              )}
              <div className="sb-take-parts" style={cols}>
                {Array.from({ length: parts }, (_, i) =>
                  row.covers[0] > i || i > row.covers[1] ? (
                    <span key={i} className="sb-part-none" aria-hidden="true" />
                  ) : (
                    <button
                      type="button"
                      key={i}
                      aria-pressed={pick[i] === row.n}
                      aria-label={fill(W.usePart, row.n, ...bars(i))}
                      className={cx('sb-part', pick[i] === row.n && 'is-picked')}
                    >
                      <Wave seed={row.seeds[i]} count={28} quiet={row.quiet[i]} />
                    </button>
                  )
                )}
              </div>
              <Button
                className="sb-take-btn"
                spoken={fill(W.hearTake, row.n, ...bars(chosenPart))}
                off={chosenPart < row.covers[0] || chosenPart > row.covers[1]}
              >
                <Icon name="play" />
              </Button>
              <Button className="sb-take-btn" spoken={fill(W.deleteTake, row.n)}>
                ×
              </Button>
            </div>
          ))}
          <i className="sb-moresign" aria-hidden="true" />
        </div>
        <div className="sb-take is-pick">
          <span className="sb-take-name">{W.yourPick}</span>
          <div className="sb-take-parts" style={cols}>
            {pick.map((n, i) => {
              const row = rows.find((item) => item.n === n);
              return (
                <div
                  key={i}
                  role="img"
                  aria-label={fill(W.pickPart, ...bars(i), n)}
                  className={cx('sb-part is-result', i === chosenPart && 'is-chosen')}
                >
                  <Wave seed={row.seeds[i]} count={28} quiet={row.quiet[i]} />
                </div>
              );
            })}
            {edges.slice(1, -1).map((edge, i) => (
              <button
                type="button"
                key={edge}
                role="slider"
                aria-label={fill(W.edgeOf, i + 1, i + 2)}
                aria-valuemin={edges[i] + 1}
                aria-valuemax={edges[i + 2] - 1}
                aria-valuenow={edge}
                aria-valuetext={fill(W.barN, edge)}
                className="sb-edge"
                style={{ left: `${((edge - edges[0]) / whole) * 100}%` }}
              />
            ))}
          </div>
          <span className="sb-take-btn" aria-hidden="true" />
          <span className="sb-take-btn" aria-hidden="true" />
        </div>
      </div>
      <div className="sb-card sb-takes-side">
        <p className="sb-strong">{fill(W.barsRange, ...bars(chosenPart))}</p>
        <Button tone="ink">{W.redoPart}</Button>
        <p>{fill(W.redoPartHint, ...bars(chosenPart))}</p>
        <p className="sb-shed3">{W.tapPart}</p>
        <p className="sb-shed3">
          {W.dragEdge} {W.joinsSmoothed}
        </p>
        <span className="sb-spacer" />
        <div className="sb-startover">
          <Button>{W.startOver}</Button>
          <p>{W.startOverHow}</p>
        </div>
      </div>
    </div>
  );
}

function NotesFold() {
  const rows = scaleRows.length;
  const beats = 16;
  const chosen = sungNotes.find((note) => note.chosen);
  const chosenName = scaleRows[chosen.row];
  return (
    <div className="sb-notes">
      <div className="sb-notegrid" data-scroll="list">
        <div className="sb-noterows" aria-hidden="true">
          <span className="sb-notecorner" />
          {[...scaleRows].reverse().map((name, i) => (
            <span key={i} className={cx(name.startsWith('A') && 'is-root')}>
              <Data>{name}</Data>
            </span>
          ))}
        </div>
        <div className="sb-notemain">
          <div className="sb-notebars" aria-hidden="true">
            {[5, 6, 7, 8].map((bar) => (
              <span key={bar}>{bar}</span>
            ))}
          </div>
          <div
            className="sb-notearea"
            role="group"
            aria-label={fill(W.notesOf, project.key)}
            data-roving=""
          >
            {sungNotes.map((note, i) => {
              const top = ((rows - 1 - note.row) / rows) * 100;
              const name = note.kept || scaleRows[note.row];
              const label = note.kept
                ? fill(W.noteKeptOut, name)
                : note.off
                  ? fill(W.noteMoved, name, note.off < 0 ? W.flat : W.sharp)
                  : fill(W.noteKept, name);
              return (
                <button
                  type="button"
                  key={i}
                  tabIndex={note.chosen ? 0 : -1}
                  aria-pressed={Boolean(note.chosen)}
                  aria-label={label}
                  className={cx('sb-note', note.chosen && 'is-chosen', note.kept && 'is-kept')}
                  data-keep-in-view={note.chosen ? '' : undefined}
                  style={{
                    left: `${(note.from / beats) * 100}%`,
                    width: `${((note.to - note.from) / beats) * 100}%`,
                    top: `${top}%`,
                    height: `${100 / rows}%`,
                  }}
                >
                  <span
                    className="sb-sung"
                    style={{ top: `${50 - note.off * 100}%` }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </div>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
      <div className="sb-card sb-notes-side">
        <Fader
          label={W.amount}
          spoken={fill(W.amountOf, W.autoPitch)}
          value={70}
          text={fill(W.percent, 70)}
        />
        <Fader label={W.speed} value={40} text={fill(W.percent, 40)} />
        <p className="sb-strong">
          {fill(W.noteMoved, chosenName, chosen.off < 0 ? W.flat : W.sharp)}
        </p>
        <Fader
          label={W.thisNote}
          spoken={fill(W.amountOf, W.thisNote)}
          value={100}
          text={fill(W.percent, 100)}
        />
        <div className="sb-row">
          <Button>{W.splitNote}</Button>
          <Switch>{W.keepAsSung}</Switch>
        </div>
        <Switch>{W.hearWithout}</Switch>
        <p className="sb-shed">{W.sungLine}</p>
        <p className="sb-shed3">{W.dragNote}</p>
      </div>
    </div>
  );
}

function TunerFold({ track }) {
  const strings = ['E', 'A', 'D', 'G', 'B', 'E'];
  return (
    <div className="sb-tunerfold">
      <div className="sb-tuner" role="img" aria-label={fill(W.tunerNeedle, 'E', W.tunerLow)}>
        <Data className="sb-tuner-note">{strings[0]}</Data>
        <div className="sb-tuner-scale" aria-hidden="true">
          <span className="sb-tuner-mid" />
          <span className="sb-tuner-needle" style={{ left: '38%' }} />
        </div>
        <p className="sb-strong">{W.tunerLow}</p>
      </div>
      <div className="sb-card sb-tuner-side">
        <Choice className="sb-device">{fill(W.tuning, W.tuningStandard)}</Choice>
        <div className="sb-strings" role="group" aria-label={W.strings}>
          {strings.map((name, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={i === 0}
              aria-label={fill(W.tunerString, 6 - i)}
              className={cx('sb-btn sb-btn-plain sb-string', i === 0 && 'is-chosen')}
            >
              <Data>{name}</Data>
            </button>
          ))}
        </div>
        <Choice className="sb-device">{fill(W.input, devices.interface)}</Choice>
        <div className="sb-ampbox" role="group" aria-label={fill(W.chainOf, track.name)}>
          <Switch on className="sb-fx">
            {W.amp}
          </Switch>
          <Fader label={W.gain} value={45} text={fill(W.percent, 45)} />
          <Fader label={W.bright} value={60} text={fill(W.percent, 60)} />
          <Switch className="sb-fx">{W.echo}</Switch>
          <Switch on className="sb-fx">
            {W.reverb}
          </Switch>
        </div>
        <p className="sb-shed3">{fill(W.takesMoved, 12)}</p>
      </div>
    </div>
  );
}

const BAR = {
  empty: { status: W.ready, position: '1.1' },
  counting: {
    transport: 'recording',
    status: W.countingIn,
    position: '4.3',
    stopWord: <Sized laptop={W.stopRecording} phone={W.stop} />,
  },
  recording: { transport: 'recording', status: fill(W.recordingTake, 3), position: '7.2' },
  tooloud: {
    transport: 'recording',
    status: <Sized laptop={fill(W.recordingTake, 3)} phone={W.tooLoud} />,
    linePhone: fill(W.recordingTake, 3),
    position: '7.2',
  },
  aftertake: { status: W.ready, position: '1.1' },
  takes: {
    status: W.playing,
    playing: true,
    position: '9.3',
    loop: true,
    range: [5, 12],
    linePhone: fill(W.loopBars, 5, 12),
  },
  manytakes: {
    status: W.playing,
    playing: true,
    position: '9.3',
    loop: true,
    range: [5, 12],
    linePhone: fill(W.loopBars, 5, 12),
  },
  notes: {
    status: W.playing,
    playing: true,
    position: '6.2',
    loop: true,
    range: [5, 8],
    linePhone: fill(W.loopBars, 5, 8),
  },
  guitar: { status: W.ready, position: '1.1' },
  loading: { transport: 'none' },
  asking: { status: W.micAskingStatus, position: '1.1' },
  blocked: { status: W.micBlockedStatus, position: '1.1' },
  noinput: { status: W.noMicStatus, position: '1.1' },
};

// state: empty, asking, blocked, noinput, counting, recording, tooloud,
// aftertake, takes, manytakes, notes, guitar, loading.
// firstTake: a new project. Only the track being sung shows, there is no key
// yet, and Auto Pitch is off until a key is found or set.
export function RecordPlace({
  state = 'empty',
  listening = 'speakers',
  notice,
  over,
  firstTake = false,
}) {
  const guitar = state === 'guitar';
  const chosen = guitar ? 'guitar' : 'vocal';
  const track = tracks.find((item) => item.id === chosen);
  const fold = { takes: 'takes', manytakes: 'takes', notes: 'notes', guitar: 'tuner' }[state];
  const waiting = ['asking', 'blocked', 'noinput'].includes(state);
  const live = ['counting', 'recording', 'tooloud'].includes(state);
  const ready = state === 'empty' || guitar || state === 'aftertake';
  const hear = listening === 'quick';
  const keyName = firstTake && state !== 'aftertake' ? null : project.key;
  const big = state === 'empty' || state === 'aftertake' || live;
  const apLine = !keyName
    ? W.autoPitchNeedsKey
    : `${fill(W.autoPitchHint, project.key)} ${hear ? W.autoPitchLive : W.autoPitchAfter}`;
  const tooLate = listening === 'bluetooth' && ready;
  const bar = {
    ...(BAR[state] || BAR.empty),
    ...(tooLate ? { status: W.bluetoothStatus } : {}),
    line: tooLate ? W.bluetoothBarLine : ready ? fill(W.recordsTo, track.name) : undefined,
    recordOff: waiting,
  };
  const notices = {
    dropouts: (
      <Notice action={<Button>{W.settings}</Button>}>
        <strong>{hear ? W.dropouts : <Sized laptop={W.dropouts} phone={W.dropoutsShort} />}</strong>{' '}
        <span>{fill(W.dropoutsCount, 7)}</span>
      </Notice>
    ),
    storage: (
      <Notice tone="caution" action={<Button>{W.freeSpace}</Button>}>
        {fill(W.storageLow, 6)}
      </Notice>
    ),
    offline: <Notice tone="quiet">{W.offline}</Notice>,
    missing: <Notice action={<Button tone="ink">{W.findFiles}</Button>}>{W.missingFile}</Notice>,
    deleted: (
      <Notice tone="quiet" action={<Button>{W.undo}</Button>}>
        {fill(W.takeDeleted, 4)}
      </Notice>
    ),
  };
  return (
    <Shell place="record" bar={bar} notice={notices[notice]} over={over} keyName={keyName}>
      <div
        className={cx(
          'sb-record-place',
          `is-${state}`,
          fold && `is-fold-${fold}`,
          live && 'is-live',
          firstTake ? 'is-one' : 'is-all'
        )}
      >
        <Tracks
          chosen={chosen}
          show={firstTake ? 'one' : 'all'}
          loading={state === 'loading'}
          missing={notice === 'missing'}
          firstBlock={state === 'aftertake'}
          recordingTo={state === 'recording' || state === 'tooloud' ? [5, 7.3] : null}
          playhead={
            { counting: 5, recording: 7.3, tooloud: 7.3, takes: 9.5, manytakes: 9.5, notes: 6.25 }[
              state
            ] || (state === 'loading' ? null : 1)
          }
          range={fold === 'takes' ? [5, 12] : fold === 'notes' ? [5, 8] : null}
        >
          {state === 'loading' && (
            <div className="sb-opening" role="status">
              <p>{fill(W.openingProject, project.name, 4, 9)}</p>
              <div className="sb-progress" aria-hidden="true">
                <span style={{ width: '44%' }} />
              </div>
              <Button>{W.cancel}</Button>
            </div>
          )}
        </Tracks>
        {state !== 'loading' && (
          <section
            className={cx('sb-panel', `stem-${track.stem}`)}
            aria-label={fill(W.trackNamed, track.name, track.kind)}
            data-scroll="y"
          >
            <PanelHead
              track={track}
              state={state}
              hear={hear}
              fold={fold}
              big={big}
              hearBtn={state === 'empty' || state === 'aftertake'}
              autoPitch={Boolean(keyName)}
              apLine={big && !live ? apLine : null}
            />
            {(state === 'empty' || state === 'aftertake') && (
              <div
                className={cx(
                  'sb-panel-body sb-three',
                  (listening === 'late' || listening === 'bluetooth') && 'has-warn'
                )}
              >
                <div className="sb-inputcol">
                  {state === 'aftertake' ? (
                    <Hint title={fill(W.takeIn, 1)}>
                      <p>{W.afterTakeHow}</p>
                      <p className="sb-strong">{fill(W.keyFound, project.key)}</p>
                    </Hint>
                  ) : (
                    <Hint
                      title={
                        hear ? (
                          <Sized laptop={W.pressRecord} phone={W.pressRecordShort} />
                        ) : (
                          W.pressRecord
                        )
                      }
                    >
                      <p className="sb-ap-under">{apLine}</p>
                    </Hint>
                  )}
                  <InputBlock level={0.42} hold={0.61} />
                </div>
                <HearCard hear={hear} />
                <ListeningCard kind={listening} />
              </div>
            )}
            {state === 'asking' && (
              <div className="sb-panel-body">
                <Hint title={W.micAllow} />
              </div>
            )}
            {state === 'blocked' && (
              <div className="sb-panel-body">
                <Hint title={W.micBlocked}>
                  <p>
                    <Pointer mouse={W.micBlockedHow} touch={W.micBlockedHowTouch} />
                  </p>
                  <Button tone="ink">{W.tryAgain}</Button>
                </Hint>
              </div>
            )}
            {state === 'noinput' && (
              <div className="sb-panel-body">
                <Hint title={W.noMic}>
                  <p>{W.noMicHow}</p>
                  <div className="sb-row">
                    <Button tone="ink">{W.tryAgain}</Button>
                    <Button>{W.chooseMic}</Button>
                  </div>
                </Hint>
              </div>
            )}
            {state === 'counting' && (
              <div
                className="sb-panel-body sb-count"
                role="status"
                aria-label={fill(W.countSpoken, 3, 4)}
              >
                <strong aria-hidden="true">3</strong>
                <div className="sb-count-dots" aria-hidden="true">
                  <span className="is-done" />
                  <span className="is-done" />
                  <span className="is-now" />
                  <span />
                </div>
                <p>{W.getReady}</p>
              </div>
            )}
            {(state === 'recording' || state === 'tooloud') && (
              <div className={cx('sb-panel-body sb-live', state === 'tooloud' && 'is-over')}>
                <p className="sb-hint-title">
                  {state === 'tooloud' ? W.tooLoudHow : fill(W.recordingTake, 3)}
                </p>
                <div className="sb-livewave" aria-hidden="true">
                  <Wave seed={91} count={120} quiet={[[0.62, 1]]} />
                  <span className="sb-liveline" style={{ left: '62%' }} />
                </div>
                {state === 'tooloud' ? (
                  <InputBlock level={0.93} hold={0.97} over />
                ) : (
                  <InputBlock level={0.58} hold={0.74} />
                )}
                <p className="sb-live-hint">{W.singNow}</p>
              </div>
            )}
            {fold === 'takes' && <TakesFold set={state === 'manytakes' ? manyTakes : takes} />}
            {fold === 'notes' && <NotesFold />}
            {fold === 'tuner' && <TunerFold track={track} />}
            <i className="sb-moresign" aria-hidden="true" />
          </section>
        )}
      </div>
    </Shell>
  );
}
