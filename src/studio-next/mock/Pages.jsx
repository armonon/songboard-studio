// Pages that cover a place (one way back, top left), the first-run screen, the
// Library drawer and the box for a project from a newer version.
import { W, fill } from './words.js';
import { broughtFiles, devices, libraryLoops, libraryProjects, project, stemWord } from './data.js';
import { Next, Shell } from './Shell.jsx';
import {
  Button,
  Choice,
  Data,
  Icon,
  Meter,
  PaidLabel,
  PageHead,
  Stack,
  Switch,
  Tabs,
  Wave,
  cx,
} from './ui.jsx';

// What the check does, as a picture: the clicks it plays and the clicks the
// microphone hears, with the gap between them. The gap is the number.
function PlayedHeard({ late }) {
  const ticks = [8, 30, 52, 74];
  const shift = late == null ? 0 : Math.max(3, late / 6);
  return (
    <div className="sb-playedheard" aria-hidden="true">
      <span className="sb-ph-word">{W.played}</span>
      <div className="sb-ph-row">
        {ticks.map((at) => (
          <span key={at} style={{ left: `${at}%` }} />
        ))}
      </div>
      <span className="sb-ph-word">{W.heard2}</span>
      <div className={cx('sb-ph-row is-heard', late == null && 'is-unknown')}>
        {ticks.map((at) => (
          <span key={at} style={{ left: `${at + shift}%` }} />
        ))}
      </div>
    </div>
  );
}

// state: ready, headphones (ready, listening on wired headphones), listening,
// quick (18 ms, wired), late (47 ms, speakers), bluetooth.
export function TimingCheckPage({ state = 'ready' }) {
  const wired = state === 'quick' || state === 'headphones';
  const out = wired ? devices.wired : state === 'bluetooth' ? devices.bluetooth : devices.speakers;
  const result = { quick: 18, late: 47 }[state];
  const waiting = state === 'ready' || state === 'headphones' || state === 'listening';
  return (
    <Shell
      place="record"
      bar={{
        transport: 'none',
        status:
          { listening: W.listening, ready: W.notMeasuredYet, headphones: W.notMeasuredYet }[
            state
          ] ||
          (result ? (
            W.measuredHere
          ) : (
            <>
              <span className="sb-not-phone">{W.bluetoothTitle}</span>
              <span className="sb-only-phone">{W.bluetoothBarLine}</span>
            </>
          )),
        progress: state === 'listening' ? 60 : undefined,
        next: {
          ready: <Next>{W.startCheck}</Next>,
          headphones: <Next>{W.startCheck}</Next>,
          listening: <Next plain>{W.cancel}</Next>,
          bluetooth: (
            <>
              <Next plain>{W.checkAgain}</Next>
              <Next>{W.useSpeakers}</Next>
            </>
          ),
        }[state] || (
          <>
            <Next plain>{W.checkAgain}</Next>
            <Next>{W.done}</Next>
          </>
        ),
      }}
    >
      <div className={cx('sb-page sb-timing', `is-${state}`)}>
        <PageHead backTo={W.placeRecord} title={W.timingCheck} line={W.timingLine} />
        <div className="sb-timing-cols" data-scroll="y" data-page="">
          <section className="sb-timing-main" aria-label={W.timingCheck}>
            {waiting && (
              <>
                <ol className="sb-bigsteps">
                  <li>{wired ? W.timingStepCup : W.timingStepSpeakers}</li>
                  <li>{W.timingStepQuiet}</li>
                  {wired && <li>{W.timingStepBack}</li>}
                </ol>
                <p>{state === 'listening' ? W.listening : W.timingFollows}</p>
                <PlayedHeard />
              </>
            )}
            {result && (
              <>
                <p className="sb-huge">
                  <strong>{result}</strong> <span>{W.msUnit}</span>
                </p>
                <PlayedHeard late={result} />
                <p className="sb-verdict">{state === 'quick' ? W.verdictQuick : W.verdictLate}</p>
                <p>{state === 'quick' ? W.verdictQuickHow : W.verdictLateHow}</p>
                <p>{fill(W.takesMoved, result)}</p>
                {state === 'late' && <p>{W.quickerWith}</p>}
              </>
            )}
            {state === 'bluetooth' && (
              <>
                <p className="sb-verdict">{W.bluetoothTitle}</p>
                <p>{W.bluetoothLate}</p>
                <p>{W.bluetoothHow}</p>
                <p className="sb-quiet">{W.bluetoothCheck}</p>
              </>
            )}
          </section>
          <aside className="sb-card sb-timing-side" aria-label={W.whatItMeans}>
            <Choice className="sb-device">{fill(W.microphone, devices.mic)}</Choice>
            <Choice className="sb-device">{fill(W.listeningOn, out)}</Choice>
            {result && <p>{fill(W.keptFor, devices.mic, out)}</p>}
            <h2>{W.whatItMeans}</h2>
            <dl className="sb-scale">
              <div className={cx(state === 'quick' && 'is-here')}>
                <dt>{W.scaleQuick}</dt>
                <dd>{W.verdictQuick}</dd>
              </div>
              <div className={cx(state === 'late' && 'is-here')}>
                <dt>{W.scaleLate}</dt>
                <dd>{W.scaleLateHow}</dd>
              </div>
              <div>
                <dt>{W.scaleWrong}</dt>
                <dd>{W.scaleWrongHow}</dd>
              </div>
            </dl>
            {result && (
              <label className="sb-field sb-shed3">
                <span>{W.setByHand}</span>
                <input type="text" inputMode="numeric" defaultValue={result} data-made-up="" />
              </label>
            )}
          </aside>
          <i className="sb-moresign" aria-hidden="true" />
        </div>
      </div>
    </Shell>
  );
}

// The three ways to start, each with the thing itself in the card: a recorded
// block, a pad block, two songs as stacks of their tracks.
const DEMO_SONGS = [
  ['vox', 'drm', 'bas', 'oth'],
  ['vox', 'drm', 'bas', 'oth'],
];
function StartArt({ kind }) {
  if (kind === 'sing')
    return (
      <span className="sb-art sb-art-wave stem-vox" aria-hidden="true">
        <Wave seed={11} count={48} quiet={[[0.45, 0.52]]} />
      </span>
    );
  if (kind === 'beat')
    return (
      <span className="sb-art sb-art-pads stem-drm" aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className={cx([1, 6, 8, 12, 15].includes(i) && 'is-hit')} />
        ))}
      </span>
    );
  return (
    <span className="sb-art sb-art-songs" aria-hidden="true">
      {DEMO_SONGS.map((stems, n) => (
        <span key={n} className="sb-art-song">
          {stems.map((stem, i) => (
            <span key={i} className={`stem-${stem}`}>
              <Wave seed={20 + n * 7 + i} count={26} />
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
export function Starts({ small }) {
  const tiles = [
    ['sing', W.startSing, W.startSingHint],
    ['beat', W.startBeat, W.startBeatHint],
    ['songs', W.startPlay, W.startPlayHint],
  ];
  return (
    <div className={cx('sb-tiles', small && 'is-small')}>
      {tiles.map(([kind, title, hint]) => (
        <button type="button" key={kind} className="sb-tile">
          <StartArt kind={kind} />
          <span className="sb-tile-words">
            <strong>{title}</strong>
            <span>{hint}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

// Before a project is open there are no places, no project and no bar.
export function FirstRun({ over }) {
  return (
    <Shell fresh place={null} bar={{ transport: 'none' }} over={over}>
      <div className="sb-first" data-scroll="y">
        <Starts />
        <div className="sb-first-more">
          <Button big>{W.bringIn}</Button>
          <Button big>{W.openProject}</Button>
        </div>
        <p className="sb-first-drop">{W.dropAnywhere}</p>
        <p className="sb-first-free">{W.freeLine}</p>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </Shell>
  );
}

// state: files (five files dropped), empty (nothing dropped yet).
export function BringInPage({ state = 'files' }) {
  const empty = state === 'empty';
  return (
    <Shell
      fresh
      place={null}
      bar={{
        transport: 'none',
        status: empty ? W.noFilesYet : fill(W.filesFound, broughtFiles.length),
        line: empty ? undefined : fill(W.found, 128, 'F major'),
        next: <Next off={empty}>{W.makeProject}</Next>,
      }}
    >
      <div className="sb-page sb-bring">
        <PageHead backTo={W.library} title={W.bringIn} line={W.bringLine} />
        <div className="sb-bring-cols" data-scroll="y">
          <ol className="sb-bigsteps">
            <li>{W.bringStep1}</li>
            <li>
              {W.bringStep2}
              <div className="sb-drop">
                <p>{W.dropHere}</p>
                <Button tone={empty ? 'ink' : 'plain'}>{W.chooseFiles}</Button>
              </div>
            </li>
            <li>{W.bringStep3}</li>
          </ol>
          {empty ? (
            <section className="sb-card sb-bring-files is-empty" aria-label={W.bringStep3}>
              <h2>{W.noFilesYet}</h2>
              <p>{W.bringEmptyHow}</p>
              <Stack stems={['vox', 'drm', 'bas', 'oth']} className="sb-cover" />
            </section>
          ) : (
            <section className="sb-card sb-bring-files" aria-label={W.bringStep3}>
              <h2>{W.bringStep3}</h2>
              <ul>
                {broughtFiles.map((item) => (
                  <li key={item.file} className={`stem-${item.stem}`}>
                    <span className="sb-chip" aria-hidden="true" />
                    <Data className="sb-file">{item.file}</Data>
                    <Choice spoken={fill(W.fileStem, item.file)}>{stemWord[item.stem]}</Choice>
                  </li>
                ))}
              </ul>
              <p className="sb-strong">{fill(W.found, 128, 'F major')}</p>
              <p>{W.foundHint}</p>
            </section>
          )}
          <i className="sb-moresign" aria-hidden="true" />
        </div>
      </div>
    </Shell>
  );
}

function Group({ title, children, className, open }) {
  return (
    <section className={cx('sb-group', className, open && 'is-open')} aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

// On a phone Settings is a list of its groups, each with what it is set to;
// a press opens one group as its own page (`open`: sound, controllers).
// A laptop shows every group at once.
export function SettingsPage({ noMidi = false, open }) {
  const openTitle = { sound: W.groupSound, controllers: W.groupControllers }[open];
  const rows = [
    [W.groupSound, <Data key="d">{`${devices.mic}, ${devices.wired}`}</Data>],
    [W.groupRecording, fill(W.countIn, W.oneBar)],
    [W.groupProject, fill(W.timeSignature, project.beatsInBar)],
    [W.groupControllers, noMidi ? W.noMidiShort : W.padKeys],
    [W.groupAccount, W.signedOut],
    [W.groupHelp, W.guide],
  ];
  return (
    <Shell place={null} moreLit bar={{ transport: 'none' }}>
      <div className={cx('sb-page sb-settings-page', open ? 'has-open' : 'is-index')}>
        <PageHead
          backTo={W.placeRecord}
          backToPhone={open ? W.settings : undefined}
          title={W.settings}
          titlePhone={openTitle}
          line={W.settingsLine}
        />
        <ul className="sb-setlist" aria-label={W.settings}>
          {rows.map(([title, now]) => (
            <li key={title}>
              <button type="button" className="sb-btn sb-btn-plain sb-setrow">
                <span className="sb-setrow-words">
                  <strong>{title}</strong>
                  <small>{now}</small>
                </span>
                <Icon name="forward" />
              </button>
            </li>
          ))}
        </ul>
        <div className="sb-groups" data-scroll="y" data-page="">
          <Group title={W.groupSound} className="is-sound" open={open === 'sound'}>
            <div className="sb-sound-now">
              <small className="sb-only-phone sb-posterlabel">{W.soundLate}</small>
              <p className="sb-poster">
                <strong>18</strong> <span>{W.msUnit}</span>
              </p>
              <p>{fill(W.keptFor, devices.mic, devices.wired)}</p>
            </div>
            <Choice>{fill(W.microphone, devices.mic)}</Choice>
            <small className="sb-setlabel">{W.inputLevel}</small>
            <Meter
              upright={false}
              spoken={W.inputLevel}
              value={0.4}
              hold={0.58}
              className="sb-setmeter"
            />
            <Choice>{fill(W.listeningOn, devices.wired)}</Choice>
            <Button className="sb-setbtn">{W.timingCheck}</Button>
          </Group>
          <Group title={W.groupRecording}>
            <Choice>{fill(W.countIn, W.oneBar)}</Choice>
            <Choice>{fill(W.clickSound, W.woodBlock)}</Choice>
            <Switch on>{W.hearMyself}</Switch>
            <Switch on>{W.autoPitchWhen}</Switch>
            <p>{W.autoPitchWhenHint}</p>
          </Group>
          <Group title={W.groupProject}>
            <Choice>{fill(W.timeSignature, project.beatsInBar)}</Choice>
            <Button>{W.saveCopy}</Button>
            <Button>{W.earlierVersions}</Button>
            <Button>{W.bringIn}</Button>
          </Group>
          <Group title={W.groupControllers} open={open === 'controllers'}>
            {!noMidi && <Switch>{W.midiKeys}</Switch>}
            {!noMidi && <Button>{W.learnControl}</Button>}
            <Switch on>{W.padKeys}</Switch>
            {noMidi && (
              <p className="sb-warn">
                {W.noMidiShort} {W.useChrome}
              </p>
            )}
          </Group>
          <Group title={W.groupAccount}>
            <p>{W.signedOut}</p>
            <Button>{W.signIn}</Button>
            <p className="sb-strong">{W.whatIsPaid}</p>
            <p>{W.whatIsPaidHint}</p>
          </Group>
          <Group title={W.groupHelp}>
            <Button>{W.guide}</Button>
            <Button>{W.shortcuts}</Button>
            <Button>{W.allCommands}</Button>
            <Button>{W.healthCheck}</Button>
          </Group>
          <i className="sb-moresign" aria-hidden="true" />
        </div>
      </div>
    </Shell>
  );
}

// tab: projects, loops. empty: no projects yet.
export function LibraryDrawer({ tab = 'projects', empty = false }) {
  const loops = tab === 'loops';
  return (
    <div className="sb-scrim">
      <aside
        className="sb-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={W.library}
        data-scroll="list"
      >
        <div className="sb-drawer-head">
          <h2>{W.library}</h2>
          <Button>{W.close}</Button>
        </div>
        <Tabs
          spoken={W.library}
          items={[W.projects, W.loops]}
          chosen={loops ? W.loops : W.projects}
        />
        <input
          type="search"
          className="sb-search"
          aria-label={loops ? W.searchLoops : W.searchProjects}
          placeholder={loops ? W.searchLoops : W.searchProjects}
        />
        {loops && <p className="sb-quiet">{fill(W.loopsFit, project.key, project.tempo)}</p>}
        {!loops && empty && (
          <div className="sb-drawer-empty" data-scroll="list">
            <p className="sb-hint-title">{W.noProjects}</p>
            <p>{W.noProjectsHint}</p>
            <Starts small />
            <i className="sb-moresign" aria-hidden="true" />
          </div>
        )}
        {!loops && !empty && (
          <ul className="sb-list" data-scroll="list">
            {libraryProjects.map((item) => (
              <li key={item.name}>
                <button
                  type="button"
                  aria-pressed={Boolean(item.chosen)}
                  aria-label={fill(W.openNamed, item.name)}
                  className={cx('sb-listrow sb-projectrow', item.chosen && 'is-chosen')}
                >
                  <Stack stems={item.stems} />
                  <span className="sb-listrow-words">
                    <Data className="sb-list-name">{item.name}</Data>
                    <small>{fill(W.projectMeta, item.tempo, item.key, item.when)}</small>
                  </span>
                  <Data className="sb-list-date">{item.date}</Data>
                </button>
              </li>
            ))}
            <li className="sb-moresign" aria-hidden="true" />
          </ul>
        )}
        {loops && (
          <ul className="sb-list" data-scroll="list">
            {libraryLoops.map((item, i) => (
              <li key={item.name} className="sb-looprow">
                <Button
                  className={cx('sb-loopplay', i === 1 && 'is-playing')}
                  spoken={fill(i === 1 ? W.stopNamed : W.previewNamed, item.name)}
                >
                  <Icon name={i === 1 ? 'pause' : 'play'} />
                </Button>
                <button
                  type="button"
                  aria-pressed={i === 1}
                  aria-label={fill(W.chooseNamed, item.name)}
                  className={cx('sb-listrow', i === 1 && 'is-chosen')}
                >
                  <Data className="sb-list-name">{item.name}</Data>
                  <small>{fill(W.loopMeta, item.tempo, item.key || W.drums)}</small>
                </button>
                <span className="sb-looptags">
                  {item.fits && <span className="sb-fits">{W.fits}</span>}
                  {item.paid ? <PaidLabel /> : <span className="sb-free">{W.freeLoops}</span>}
                </span>
              </li>
            ))}
            <li className="sb-moresign" aria-hidden="true" />
          </ul>
        )}
        <div className="sb-drawer-foot">
          {loops ? (
            <Button tone="ink" big wide>
              {W.addToProject}
            </Button>
          ) : (
            <div className="sb-row">
              {empty ? (
                <Button tone="ink" big>
                  {W.newProject}
                </Button>
              ) : (
                <>
                  <Button tone="ink" big>
                    {W.open}
                  </Button>
                  <Button big>{W.newProject}</Button>
                </>
              )}
            </div>
          )}
          {!loops && (
            <div className="sb-row">
              <Button>{W.openFile}</Button>
              <Button>{W.bringIn}</Button>
            </div>
          )}
          <p>
            {fill(W.storage, empty ? '0.0' : '1.2', 8)} {W.onDeviceOnly}
          </p>
          <div className="sb-paidrow">
            <Button>{W.signIn}</Button>
            <span>{W.signInHint}</span>
            <PaidLabel />
          </div>
        </div>
        <i className="sb-moresign" aria-hidden="true" />
      </aside>
    </div>
  );
}

export function NewerVersionBox() {
  return (
    <div className="sb-scrim is-centre">
      <div className="sb-box" role="alertdialog" aria-modal="true" aria-label={W.newerTitle}>
        <h2>{W.newerTitle}</h2>
        <p>{W.newerHow}</p>
        <div className="sb-row">
          <Button tone="ink" big>
            {W.reload}
          </Button>
          <Button big>{W.openCopy}</Button>
          <Button big>{W.cancel}</Button>
        </div>
      </div>
    </div>
  );
}
