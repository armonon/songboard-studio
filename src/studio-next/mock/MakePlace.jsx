// Make: a beat from pads and steps, bass and keys with scale lock, and a sample
// chopped to pads.
import { W, fill } from './words.js';
import {
  NOW_STEP,
  kickHard,
  kitPads,
  padKeys,
  padOrder,
  pattern,
  project,
  rollNotes,
  rollRows,
  tracks,
} from './data.js';
import { Next, Shell } from './Shell.jsx';
import {
  Button,
  Caret,
  Choice,
  Data,
  Fader,
  Icon,
  Notice,
  PageHead,
  Pointer,
  Sized,
  Switch,
  Tabs,
  Wave,
  cx,
} from './ui.jsx';

// The tools that do not fit a small screen fold into More; none of them scroll.
function MakeHead({ chosen, children }) {
  return (
    <div className="sb-make-head">
      <Tabs spoken={W.tracks} items={[W.beat, W.bassTrack, W.keys]} chosen={chosen} />
      <Button spoken={W.addTrackSpoken}>{W.addTrack}</Button>
      <div className="sb-make-tools">{children}</div>
    </div>
  );
}

function ToolsMore() {
  return (
    <button
      type="button"
      className="sb-btn sb-btn-plain sb-toolmore"
      aria-haspopup="menu"
      data-anchor="make-more"
    >
      {W.more}
      <Caret />
    </button>
  );
}

// A row of lettered or numbered choices where exactly one is chosen.
function Letters({ spoken, items, chosen, name }) {
  return (
    <div role="tablist" aria-label={spoken} className="sb-tabs sb-letters">
      {items.map((item) => (
        <button
          type="button"
          role="tab"
          key={item}
          aria-selected={item === chosen}
          aria-label={fill(name, item)}
          className={cx('sb-btn sb-btn-plain', item === chosen && 'is-chosen')}
        >
          <Data>{item}</Data>
        </button>
      ))}
    </div>
  );
}

// A pad is grey when idle and floods with its track's colour while its sound
// plays. The chosen pad (its steps, level and tune are showing) has an ink edge.
function Pads({ empty, stem, chosen = 0, sounding = [], sliced }) {
  return (
    <div
      className={cx('sb-pads', stem && `stem-${stem}`, sliced && 'is-sliced')}
      role="group"
      aria-label={W.pads}
      data-roving=""
    >
      {padOrder.map((i) => (
        <button
          type="button"
          key={i}
          tabIndex={i === chosen ? 0 : -1}
          aria-pressed={i === chosen}
          aria-label={sliced ? fill(W.sliceOf, i + 1) : fill(W.padName, kitPads[i], i + 1)}
          className={cx(
            'sb-pad',
            i === chosen && 'is-chosen',
            !empty && sounding.includes(i) && 'is-hit'
          )}
        >
          {!sliced && <Data className="sb-pad-key">{padKeys[i]}</Data>}
          <span className="sb-pad-name">{sliced ? fill(W.slice, i + 1) : kitPads[i]}</span>
        </button>
      ))}
    </div>
  );
}

// Every sound of the kit, in the order of the pads, 16 steps each. A hit wears
// the track's colour (half height when soft). The step that is playing is
// outlined down the whole column and its number is in ink.
function StepGrid({ empty }) {
  return (
    <div className="sb-steps" role="group" aria-label={W.steps} data-roving="">
      <div className="sb-stepruler" aria-hidden="true">
        <span />
        <div className="sb-stepcells">
          {Array.from({ length: 16 }, (_, i) => (
            <span key={i} className={cx(i % 4 === 0 && 'is-beat', i === NOW_STEP && 'is-now')}>
              {i + 1}
            </span>
          ))}
        </div>
      </div>
      {pattern.map((row, r) => (
        <div key={row.name} className={cx('sb-steprow', row.pad === 0 && 'is-chosen')}>
          <span className="sb-step-name">{row.name}</span>
          <div className="sb-stepcells">
            {row.steps.map((hit, i) => {
              const on = !empty && hit > 0;
              return (
                <button
                  type="button"
                  key={i}
                  tabIndex={r === 0 && i === 0 ? 0 : -1}
                  aria-pressed={on}
                  aria-label={fill(on ? W.stepOn : W.stepOff, row.name, i + 1)}
                  data-dense=""
                  className={cx(
                    'sb-step',
                    on && 'is-on',
                    on && hit === 1 && 'is-soft',
                    Math.floor(i / 4) % 2 === 1 && 'is-alt',
                    i === NOW_STEP && 'is-now'
                  )}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// The whole beat as a picture, for a screen too small for 256 steps you can
// press: every sound, every hit, the playing step, the chosen sound's row.
function BeatMap({ empty }) {
  return (
    <div className="sb-beatmap" role="img" aria-label={fill(W.wholeBeat, 1)}>
      <div className="sb-mapruler">
        <span />
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className={cx(i % 4 === 0 && 'is-beat', i === NOW_STEP && 'is-now')}>
            {i + 1}
          </span>
        ))}
      </div>
      {pattern.map((row) => (
        <div
          key={row.name}
          className={cx(
            'sb-maprow',
            row.pad === 0 && 'is-chosen',
            row.pad !== 0 && (empty || !row.steps.some((hit) => hit > 0)) && 'is-silent'
          )}
        >
          <span className="sb-maprow-name">{row.name}</span>
          {row.steps.map((hit, i) => (
            <span
              key={i}
              className={cx(
                !empty && hit > 0 && 'is-on',
                Math.floor(i / 4) % 2 === 1 && 'is-alt',
                i === NOW_STEP && 'is-now'
              )}
            />
          ))}
        </div>
      ))}
      <p className="sb-mapline">
        {empty
          ? W.soundsNone
          : fill(
              W.soundsPlay,
              pattern.filter((row) => row.pad === 0 || row.steps.some((hit) => hit > 0)).length
            )}
      </p>
    </div>
  );
}

// The chosen sound's 16 steps, large enough for a thumb.
function ChosenSteps({ empty }) {
  const row = pattern.find((item) => item.pad === 0);
  return (
    <div
      className="sb-onesteps"
      role="group"
      aria-label={fill(W.stepsFor, row.name)}
      data-roving=""
    >
      {row.steps.map((hit, i) => {
        const on = !empty && hit > 0;
        return (
          <button
            type="button"
            key={i}
            tabIndex={i === 0 ? 0 : -1}
            aria-pressed={on}
            aria-label={fill(on ? W.stepOn : W.stepOff, row.name, i + 1)}
            className={cx(
              'sb-step',
              on && 'is-on',
              on && hit === 1 && 'is-soft',
              Math.floor(i / 4) % 2 === 1 && 'is-alt',
              i === NOW_STEP && 'is-now'
            )}
          />
        );
      })}
    </div>
  );
}

// How hard each hit of the chosen sound lands: one bar per hit, dragged up or down.
function HardLane() {
  return (
    <div className="sb-hard" role="group" aria-label={fill(W.howHardOf, W.kick)} data-roving="">
      <span className="sb-step-name">{W.howHard}</span>
      <div className="sb-stepcells">
        {kickHard.map((value, i) =>
          value ? (
            <button
              type="button"
              key={i}
              role="slider"
              tabIndex={i === 0 ? 0 : -1}
              aria-label={fill(W.hardStep, i + 1)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={value * 100}
              aria-valuetext={fill(W.percent, value * 100)}
              aria-orientation="vertical"
              className="sb-hardbar"
              style={{ '--part': value }}
            />
          ) : (
            <span key={i} />
          )
        )}
      </div>
    </div>
  );
}

function BeatView({ empty, hard }) {
  return (
    <>
      <MakeHead chosen={W.beat}>
        <Choice>{fill(W.kit, W.roundKit)}</Choice>
        <Choice>{fill(W.lengthValue, fill(W.bars, 2))}</Choice>
        <Fader
          className="sb-swing sb-tool-extra"
          label={W.swing}
          value={56}
          min={50}
          max={75}
          text={fill(W.percent, 56)}
        />
        <Choice className="sb-tool-extra">{fill(W.snap, W.sixteenth)}</Choice>
        <Button className="sb-tool-extra">{W.tidyTiming}</Button>
        <ToolsMore />
        <span className="sb-spacer" />
        <Button off={empty} className="sb-tool-extra">
          {W.clear}
        </Button>
        <Button className="sb-tool-phone-extra">{W.chop}</Button>
      </MakeHead>
      <div className={cx('sb-beat stem-drm', hard && 'is-hard')}>
        <div className="sb-beat-pads">
          <Pads empty={empty} sounding={[0, 2]} />
          <div className="sb-padcard" role="group" aria-label={fill(W.padName, W.kick, 1)}>
            <p className="sb-strong">{W.kick}</p>
            <Fader
              label={W.level}
              spoken={fill(W.levelOf, W.kick)}
              value={-3}
              min={-24}
              max={6}
              text={fill(W.levelDb, '−3.0')}
            />
            <Fader label={W.tune} value={0} min={-12} max={12} text="0" />
            <Choice>{W.swapSound}</Choice>
          </div>
        </div>
        <div className="sb-beat-side">
          <div className="sb-beat-top">
            <Letters
              spoken={W.variations}
              items={['A', 'B', 'C', 'D']}
              chosen="A"
              name={W.variationN}
            />
            <Tabs
              spoken={W.barsRuler}
              items={[fill(W.barN, 1), fill(W.barN, 2)]}
              chosen={fill(W.barN, 1)}
            />
            <Button className="sb-tool-extra">{fill(W.copyBar, 1, 2)}</Button>
          </div>
          <BeatMap empty={empty} />
          <StepGrid empty={empty} />
          <p className="sb-stepsfor">
            {hard ? (
              <>
                <span className="sb-not-phone">{fill(W.stepsFor, W.kick)}</span>
                <span className="sb-only-phone">{fill(W.howHardTouch, W.kick)}</span>
              </>
            ) : (
              fill(W.stepsFor, W.kick)
            )}
          </p>
          <ChosenSteps empty={empty} />
          {hard && <HardLane />}
          <div className="sb-beat-foot">
            <Switch on className="sb-padkeys">
              {W.padKeys}
            </Switch>
            <Switch on={hard} className="sb-hardswitch">
              {W.howHard}
            </Switch>
            {empty && <Button>{W.bringBack}</Button>}
            <p>{hard ? W.howHardHint : empty ? W.emptyPattern : W.beatHint}</p>
          </div>
        </div>
      </div>
    </>
  );
}

// Phone only: one octave of keys to play, with a button each side to move an
// octave. With Scale lock on, a key outside the scale is outlined and cannot play.
const WHITE = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const SHARP_AFTER = [0, 1, 3, 4, 5];
function ScreenKeys({ octave = 3, stem = 'key' }) {
  return (
    <div className={cx('sb-playkeys', `stem-${stem}`)} role="group" aria-label={W.screenKeys}>
      <div className="sb-playkeys-head">
        <Button className="sb-iconbtn" spoken={W.octaveDown}>
          <Icon name="back" />
        </Button>
        <strong>{fill(W.octaveN, octave)}</strong>
        <Button className="sb-iconbtn" spoken={W.octaveUp}>
          <Icon name="forward" />
        </Button>
      </div>
      <div className="sb-playkeys-sharps">
        {SHARP_AFTER.map((at) => (
          <button
            type="button"
            key={at}
            aria-disabled="true"
            aria-label={fill(W.notInScale, `${WHITE[at]}♯${octave}`)}
            className="sb-playkey is-sharp is-out"
            style={{ gridColumn: `${at * 2 + 2} / span 2` }}
          >
            <Data>{`${WHITE[at]}♯`}</Data>
          </button>
        ))}
      </div>
      <div className="sb-playkeys-whites">
        {WHITE.map((name) => (
          <button
            type="button"
            key={name}
            aria-label={fill(W.playNote, `${name}${octave}`)}
            className={cx('sb-playkey', name === 'A' && 'is-root')}
          >
            <Data>{`${name}${octave}`}</Data>
          </button>
        ))}
      </div>
    </div>
  );
}

function NotesView({ noMidi, of = 'keys' }) {
  const cols = 64;
  const keysTrack = tracks.find((track) => track.id === of);
  const picked = rollNotes.find((note) => note.chosen);
  return (
    <>
      <MakeHead chosen={of === 'bass' ? W.bassTrack : W.keys}>
        <Choice spoken={fill(W.soundSpoken, keysTrack.name, keysTrack.sound)}>
          {fill(W.sound, keysTrack.sound)}
        </Choice>
        <Switch on>{W.scaleLock}</Switch>
        <Switch className="sb-tool-extra">{W.chords}</Switch>
        <Choice className="sb-tool-extra">{fill(W.lengthValue, fill(W.bars, 4))}</Choice>
        <Choice className="sb-tool-extra">{fill(W.snap, W.sixteenth)}</Choice>
        <Button className="sb-tool-extra">{W.tidyTiming}</Button>
        <ToolsMore />
        <span className="sb-spacer" />
        <Switch on className="sb-padkeys">
          {W.padKeys}
        </Switch>
      </MakeHead>
      <div className="sb-roll-wrap">
        <p className="sb-roll-line">
          {fill(W.scaleLockHint, project.key, 5)}{' '}
          <Pointer mouse={W.keysHint} touch={W.keysHintTouch} />
        </p>
        {noMidi && (
          <p className="sb-roll-line sb-warn">
            <Pointer mouse={W.noMidi} touch={W.noMidiTouch} /> {W.useChrome}
          </p>
        )}
        <div className={cx('sb-roll', `stem-${keysTrack.stem}`)} data-scroll="list">
          <div
            className="sb-rollrows"
            role="group"
            aria-label={W.pianoKeys}
            data-roving=""
            data-stays=""
          >
            <span className="sb-rollcorner" aria-hidden="true" />
            {rollRows.map((name, i) => (
              <button
                type="button"
                key={i}
                tabIndex={i === 0 ? 0 : -1}
                aria-label={fill(W.hearNote, name)}
                className={cx('sb-key', name.startsWith('A') && 'is-root')}
                data-dense=""
              >
                <Data>{name}</Data>
              </button>
            ))}
          </div>
          <div className="sb-rollmain">
            <div className="sb-rollbars" aria-hidden="true">
              {[1, 2, 3, 4].map((bar) => (
                <span key={bar}>{bar}</span>
              ))}
            </div>
            <div
              className="sb-rollarea"
              role="group"
              aria-label={fill(W.notesOf, project.key)}
              data-roving=""
            >
              {rollNotes.map((note, i) => (
                <button
                  type="button"
                  key={i}
                  tabIndex={note.chosen ? 0 : -1}
                  aria-pressed={Boolean(note.chosen)}
                  aria-label={fill(
                    W.noteAt,
                    rollRows[note.row],
                    Math.floor(note.at / 16) + 1,
                    Math.floor((note.at % 16) / 4) + 1
                  )}
                  className={cx('sb-rollnote', note.chosen && 'is-chosen')}
                  data-dense=""
                  data-keep-in-view={note.chosen ? '' : undefined}
                  style={{
                    left: `${(note.at / cols) * 100}%`,
                    width: `${(note.len / cols) * 100}%`,
                    top: `${(note.row / rollRows.length) * 100}%`,
                    height: `${100 / rollRows.length}%`,
                  }}
                />
              ))}
            </div>
          </div>
          <i className="sb-moresign" aria-hidden="true" />
        </div>
        <div className="sb-notebtns" role="group" aria-label={W.notes}>
          <strong>
            {fill(
              W.noteChosen,
              rollRows[picked.row],
              Math.floor(picked.at / 16) + 1,
              Math.floor((picked.at % 16) / 4) + 1
            )}
          </strong>
          <Choice>{fill(W.noteHard, fill(W.percent, 80))}</Choice>
          <Button>{W.deleteNote}</Button>
        </div>
        <ScreenKeys stem={keysTrack.stem} />
      </div>
    </>
  );
}

const named = (id) => tracks.find((track) => track.id === id).name;
const BAR = {
  pads: {
    status: W.starterPlaying,
    playing: true,
    position: '1.2',
    loop: true,
    linePhone: fill(W.recordsTo, named('beat')),
  },
  hard: {
    status: <Sized laptop={W.playing} phone={W.starterPlaying} />,
    playing: true,
    position: '1.2',
    loop: true,
    linePhone: fill(W.recordsTo, named('beat')),
  },
  empty: {
    status: W.playing,
    playing: true,
    position: '1.2',
    loop: true,
    linePhone: fill(W.recordsTo, named('beat')),
  },
  notes: {
    status: W.playing,
    playing: true,
    position: '2.3',
    loop: true,
    linePhone: fill(W.recordsTo, named('keys')),
  },
  bass: {
    status: W.playing,
    playing: true,
    position: '2.3',
    loop: true,
    linePhone: fill(W.recordsTo, named('bass')),
  },
};

// state: pads, hard (the How hard lane is open), empty, notes.
export function MakePlace({ state = 'pads', noMidi = false, over }) {
  return (
    <Shell
      place="make"
      over={over}
      bar={BAR[state]}
      notice={
        noMidi ? (
          <Notice tone="quiet">
            <span>
              <Sized laptop={W.noMidi} phone={W.noMidiTouch} />
            </span>{' '}
            <span>{W.useChrome}</span>
          </Notice>
        ) : null
      }
    >
      <div className={cx('sb-make', `is-${state}`)}>
        {state === 'notes' || state === 'bass' ? (
          <NotesView of={state === 'bass' ? 'bass' : 'keys'} />
        ) : (
          <BeatView empty={state === 'empty'} hard={state === 'hard'} />
        )}
      </div>
    </Shell>
  );
}

// Chop a sample: a page of Make. The pads wear the colour of the track the
// sample came from. One numbering: pad 3 plays the piece marked 3.
export function ChopPage() {
  const cuts = [0, 5, 11, 18, 24, 31, 36, 43, 50, 55, 62, 68, 74, 81, 87, 93];
  const source = tracks[0];
  return (
    <Shell
      place="make"
      bar={{
        transport: 'listen',
        status: W.ready,
        line: W.chopKeeps,
        position: '1.1',
        next: <Next>{W.usePads}</Next>,
      }}
    >
      <div className="sb-page sb-chop">
        <PageHead backTo={W.placeMake} title={W.chop} line={W.chopLine} />
        <div className="sb-chop-source">
          <Choice>{fill(W.chopFrom, source.name)}</Choice>
          <Button className="sb-tool-extra">{W.chooseFile}</Button>
          <Button className="sb-tool-extra">{W.recordSample}</Button>
          <span className="sb-spacer" />
          <span className="sb-chop-by">{W.chopBy}</span>
          <Tabs
            spoken={W.chopBy}
            items={[W.chopHits, W.chopBeats, W.chopEven]}
            chosen={W.chopHits}
          />
          <Choice>{fill(W.pieces, 16)}</Choice>
        </div>
        <div className={cx('sb-chopwave', `stem-${source.stem}`)}>
          <div className="sb-chopwave-all" role="img" aria-label={fill(W.sampleWave, 16)}>
            <Wave seed={76} count={200} />
          </div>
          <div className="sb-chopwave-used" aria-hidden="true">
            <Wave
              seed={77}
              count={160}
              quiet={[
                [0.29, 0.31],
                [0.6, 0.62],
              ]}
            />
            <span
              className="sb-cut-chosen"
              style={{ left: `${cuts[2]}%`, width: `${cuts[3] - cuts[2]}%` }}
            />
            {cuts.map((cut, i) => (
              <span key={cut} className="sb-cut" style={{ left: `${cut}%` }}>
                <b>{i + 1}</b>
              </span>
            ))}
          </div>
          <button
            type="button"
            role="slider"
            aria-label={W.sampleStart}
            aria-valuemin={1}
            aria-valuemax={16}
            aria-valuenow={5}
            aria-valuetext={fill(W.barN, 5)}
            className="sb-stretch is-start"
          />
          <button
            type="button"
            role="slider"
            aria-label={W.sampleEnd}
            aria-valuemin={1}
            aria-valuemax={16}
            aria-valuenow={9}
            aria-valuetext={fill(W.barN, 9)}
            className="sb-stretch is-end"
          />
        </div>
        <div className="sb-chop-pads">
          <Pads stem={source.stem} sliced chosen={2} sounding={[2]} />
          <div className="sb-chop-piece">
            <p className="sb-strong">
              {fill(W.barsRange, 5, 8)}. {fill(W.sliceOf, 3)}
            </p>
            <div className={cx('sb-piecewave', `stem-${source.stem}`)}>
              <Wave seed={31} count={72} />
              <button
                type="button"
                role="slider"
                aria-label={W.pieceStart}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(cuts[2])}
                aria-valuetext={fill(W.percent, Math.round(cuts[2]))}
                className="sb-piece-edge is-start"
              />
              <button
                type="button"
                role="slider"
                aria-label={W.pieceEnd}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(cuts[3])}
                aria-valuetext={fill(W.percent, Math.round(cuts[3]))}
                className="sb-piece-edge is-end"
              />
            </div>
            <p className="sb-chop-hint">
              <Pointer mouse={W.chopHint} touch={W.chopHintTouch} />
            </p>
            <p className="sb-chop-hint">{W.chopStretchHint}</p>
          </div>
        </div>
      </div>
    </Shell>
  );
}
