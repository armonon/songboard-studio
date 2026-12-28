// Mix: a level, left-or-right and a chain for every track, Mix help, and the
// Finish page.
import { W, fill } from './words.js';
import { project, tracks } from './data.js';
import { Next, Shell } from './Shell.jsx';
import {
  Button,
  Caret,
  Choice,
  Data,
  Fader,
  Icon,
  Meter,
  PaidLabel,
  PageHead,
  Sized,
  Stack,
  Switch,
  Tabs,
  cx,
} from './ui.jsx';

const db = (value) => fill(W.levelDb, value.toFixed(1).replace('-', '−'));
const usual = (plain, name) => fill(W.withUsual, plain, name);

// Left or right. A small slider with a mark at the centre.
function Pan({ name, value = 0, className }) {
  const text = value === 0 ? W.centre : fill(value < 0 ? W.leftN : W.rightN, Math.abs(value));
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={fill(W.leftRightOf, name)}
      aria-valuemin={-50}
      aria-valuemax={50}
      aria-valuenow={value}
      aria-valuetext={text}
      className={cx('sb-pan', className)}
      style={{ '--at': (value + 50) / 100 }}
    >
      <span className="sb-pan-line" aria-hidden="true" />
      <span className="sb-pan-knob" aria-hidden="true" />
      <span className="sb-pan-text">{text}</span>
    </div>
  );
}

// chain: the track's effects as they are now (Mix help may have added one).
function Strip({ track, chosen, level, was, chain }) {
  const on = chain.filter((effect) => effect.on).length;
  return (
    <li className={cx('sb-strip', `stem-${track.stem}`, chosen && 'is-chosen')}>
      <button
        type="button"
        className="sb-strip-name"
        aria-pressed={chosen}
        aria-label={fill(W.trackNamed, track.name, track.kind)}
      >
        <Data>{track.name}</Data>
        <small>{track.kind}</small>
      </button>
      <Pan name={track.name} value={track.pan} className="sb-strip-pan" />
      <div className="sb-strip-level">
        <div className="sb-dbscale" aria-hidden="true">
          {['+6', '0', '−12', '−24', '−48'].map((mark) => (
            <span key={mark}>{mark}</span>
          ))}
        </div>
        <Fader
          upright
          spoken={fill(W.levelOf, track.name)}
          value={level}
          min={-48}
          max={6}
          text={db(level)}
          className="sb-levelfader"
        />
        <Meter
          spoken={fill(W.loudnessOf, track.name)}
          value={0.3 + (level + 14) / 20}
          hold={0.42 + (level + 14) / 20}
        />
      </div>
      <p className="sb-was">{was != null ? fill(W.was, db(was)) : null}</p>
      <div className="sb-strip-switches">
        <Switch className="sb-small" spoken={fill(W.muteOf, track.name)}>
          {W.mute}
        </Switch>
        <Switch className="sb-small" spoken={fill(W.soloOf, track.name)}>
          {W.solo}
        </Switch>
      </div>
      <ul className="sb-strip-chain" aria-label={fill(W.chainOf, track.name)}>
        {chain.map((effect) => (
          <li key={effect.name}>
            <Switch
              on={effect.on}
              className="sb-small sb-fx"
              spoken={fill(effect.on ? W.effectOn : W.effectOff, effect.name)}
            >
              {effect.name}
            </Switch>
          </li>
        ))}
      </ul>
      <p className="sb-strip-count">{fill(W.effectsOn, on, chain.length)}</p>
    </li>
  );
}

function MasterStrip({ level, was, loud, loudWas }) {
  return (
    <li className="sb-strip sb-strip-master">
      <div className="sb-strip-name">
        <span>{W.master}</span>
        <small>{fill(W.loudnessNow, loud)}</small>
      </div>
      <span className="sb-strip-pan" aria-hidden="true" />
      <div className="sb-strip-level">
        <div className="sb-dbscale" aria-hidden="true">
          {['+6', '0', '−12', '−24', '−48'].map((mark) => (
            <span key={mark}>{mark}</span>
          ))}
        </div>
        <Fader
          upright
          spoken={W.masterLevel}
          value={level}
          min={-48}
          max={6}
          text={db(level)}
          className="sb-levelfader"
        />
        <Meter spoken={fill(W.loudnessSpoken, loud)} value={0.7} hold={0.8} />
      </div>
      <p className="sb-was">
        {was != null ? `${fill(W.was, db(was))}, ${fill(W.loudnessNow, loudWas)}` : null}
      </p>
    </li>
  );
}

// One effect of a chain: a grip to move it, its switch, its usual name in small
// type, and More. Its sliders sit under its own switch and are not shown while
// it is off. More holds the controls an engineer expects, under their usual names.
function Effect({ name, usualName, on = true, open = false, children, more }) {
  return (
    <li className={cx('sb-effect', on ? 'is-on' : 'is-off', open && 'is-open')}>
      <div className="sb-effect-head">
        <button type="button" className="sb-grip" aria-label={fill(W.moveEffect, name)}>
          <svg viewBox="0 0 10 16" aria-hidden="true">
            <path d="M1 1h3v3H1zM6 1h3v3H6zM1 6.5h3v3H1zM6 6.5h3v3H6zM1 12h3v3H1zM6 12h3v3H6z" />
          </svg>
        </button>
        <Switch on={on} className="sb-fx" spoken={fill(on ? W.effectOn : W.effectOff, name)}>
          {name}
        </Switch>
        {usualName && <small className="sb-usual">{fill(W.usual, usualName)}</small>}
        <span className="sb-spacer" />
        {on && more && (
          <button
            type="button"
            className="sb-btn sb-btn-clear sb-small sb-fxmore"
            aria-expanded={open}
            aria-label={fill(W.moreOf, name)}
            data-anchor={open ? 'effect-more' : undefined}
          >
            {W.more}
            <Caret />
          </button>
        )}
      </div>
      {on && children && <div className="sb-effect-controls">{children}</div>}
      {on && open && <div className="sb-effect-more">{more}</div>}
    </li>
  );
}

const amount = (of, value) => (
  <Fader
    label={W.amount}
    spoken={fill(W.amountOf, of)}
    value={value}
    text={fill(W.percent, value)}
  />
);

function ChainFold({ track }) {
  return (
    <aside
      className={cx('sb-side', `stem-${track.stem}`)}
      aria-label={fill(W.chainOf, track.name)}
      data-scroll="list"
    >
      <Button tone="clear" className="sb-back sb-chain-back">
        <Icon name="back" />
        <span>{fill(W.backTo, W.placeMix)}</span>
      </Button>
      <div className="sb-side-head">
        <h2>
          <Data>{track.name}</Data>
        </h2>
        <Choice spoken={fill(W.soundSpoken, track.name, track.sound)}>
          {fill(W.sound, track.sound)}
        </Choice>
      </div>
      <Pan name={track.name} value={track.pan} className="sb-only-phone" />
      <Button className="sb-chain-open" spoken={fill(W.chainOf, track.name)}>
        <span>{fill(W.effectsOn, 5, 6)}</span>
        <Icon name="forward" />
      </Button>
      <ol className="sb-effects">
        <Effect name={W.cleanUp} usualName={W.usualCleanUp} more>
          <Switch on className="sb-small">
            {W.cutRumble}
          </Switch>
        </Effect>
        <Effect name={W.autoPitch} usualName={W.usualAutoPitch} more>
          {amount(W.autoPitch, 70)}
        </Effect>
        <Effect
          name={W.tone}
          usualName={W.usualTone}
          open
          more={
            <div className="sb-three-up">
              <Fader label={W.fxLowBelow} value={120} min={40} max={400} text={fill(W.hz, 120)} />
              <Fader label={W.fxMidAt} value={1.2} min={0.2} max={5} text={fill(W.khz, '1.2')} />
              <Fader label={W.fxHighAbove} value={6} min={2} max={12} text={fill(W.khz, 6)} />
            </div>
          }
        >
          <div className="sb-three-up">
            <Fader label={W.low} value={-2} min={-12} max={12} text={db(-2)} />
            <Fader label={W.mid} value={0} min={-12} max={12} text={db(0)} />
            <Fader label={W.high} value={1.5} min={-12} max={12} text={db(1.5)} />
          </div>
        </Effect>
        <Effect
          name={W.squash}
          usualName={W.usualSquash}
          more={
            <>
              <Fader
                label={usual(W.fxStartsAt, W.usualThreshold)}
                value={-18}
                min={-48}
                max={0}
                text={db(-18)}
              />
              <Fader
                label={usual(W.fxHowMuch, W.usualRatio)}
                value={3}
                min={1}
                max={10}
                text={fill(W.ratioValue, 3)}
              />
              <Fader
                label={usual(W.fxHowFast, W.usualAttack)}
                value={10}
                min={1}
                max={100}
                text={fill(W.ms, 10)}
              />
              <Fader
                label={usual(W.fxLetsGo, W.usualRelease)}
                value={120}
                min={20}
                max={1000}
                text={fill(W.ms, 120)}
              />
            </>
          }
        >
          {amount(W.squash, 40)}
          <div className="sb-squashmeter">
            <Meter
              upright={false}
              spoken={fill(W.squashMeter, 4)}
              value={0.33}
              hold={0.5}
              className="sb-pull"
            />
            <span>{fill(W.squashMeter, 4)}</span>
          </div>
        </Effect>
        <Effect name={W.echo} usualName={W.usualEcho} on={false} more>
          {amount(W.echo, 20)}
          <Choice>{fill(W.fxTimeValue, W.eighth)}</Choice>
          <Fader label={W.fxRepeats} value={3} min={1} max={8} text="3" />
        </Effect>
        <Effect name={W.reverb} more>
          <div className="sb-two-up">
            {amount(W.reverb, 22)}
            <Fader label={W.length} value={1.8} min={0.2} max={6} text={fill(W.seconds, '1.8')} />
          </div>
        </Effect>
      </ol>
      <div className="sb-row">
        <Button spoken={fill(W.addEffectSpoken, track.name)} anchor="effect">
          {W.addEffect}
        </Button>
      </div>
      <p className="sb-quiet">{W.chainOrderHint}</p>
      <i className="sb-moresign" aria-hidden="true" />
    </aside>
  );
}

// What Mix help did, as a list you can turn off line by line. The strips beside
// it show the same changes: every number here is the number there.
// Before Mix help has run: what it will do, and the one button that starts it.
function MixHelpStart() {
  return (
    <aside className="sb-side sb-help sb-help-start" aria-label={W.mixHelp}>
      <div className="sb-side-head">
        <h2>{W.mixHelpStartTitle}</h2>
      </div>
      <p>{W.mixHelpStartLine}</p>
      <Button tone="ink">{W.mixHelpStart}</Button>
      <p className="sb-quiet">{W.mixHelpNotYet}</p>
    </aside>
  );
}

function MixHelpFold({ changes, left }) {
  const [vocal, guitar, beat] = tracks;
  return (
    <aside className="sb-side sb-help" aria-label={W.mixHelp} data-scroll="list">
      <div className="sb-side-head">
        <h2>{fill(W.mixHelpTitle, changes.filter((change) => change.on).length)}</h2>
      </div>
      <p className="sb-help-line">{W.mixHelpLine}</p>
      <ul className="sb-changes">
        {changes.map((change) => (
          <li key={change.text}>
            <Switch on={change.on}>{change.text}</Switch>
          </li>
        ))}
      </ul>
      <Button className="sb-help-morebtn" anchor="help-more">
        {W.more}
        <Caret />
      </Button>
      <p className="sb-help-line">
        {fill(W.helpLeft, left.join(', '))} {W.helpLeftHow}
      </p>
      <div className="sb-leave" role="group" aria-label={W.leaveAlone}>
        <span className="sb-rowlabel">{W.leaveAlone}</span>
        {tracks.map((track) => (
          <Switch
            key={track.id}
            on={track.id === 'keys'}
            className="sb-small"
            spoken={fill(W.leaveAloneOf, track.name)}
          >
            <Data>{track.name}</Data>
          </Switch>
        ))}
      </div>
      <div className="sb-heard">
        <p>
          <strong>{W.heard}</strong> {fill(W.heardAs, vocal.name, W.heardVoice)},{' '}
          {fill(W.heardAs, beat.name, W.heardDrums)}, {fill(W.heardAs, guitar.name, W.heardGuitar)}
        </p>
        <Button spoken={W.changeHeard}>{W.change}</Button>
      </div>
      <Fader
        label={W.amount}
        spoken={fill(W.amountOf, W.mixHelp)}
        value={100}
        text={fill(W.percent, 100)}
      />
      <div className="sb-row">
        <Switch>{W.hearBefore}</Switch>
        <Button>{W.listenAgain}</Button>
      </div>
      <p className="sb-quiet">
        {W.sameLoudness} {W.listenAgainHow}
      </p>
      <div className="sb-row sb-help-actions">
        <Button>{W.undoAll}</Button>
        <Button tone="ink">{W.keep}</Button>
      </div>
      <i className="sb-moresign" aria-hidden="true" />
    </aside>
  );
}

// What Mix help changed in the made-up song. One change is turned off, to show
// that a change you turn off is put back on its strip.
function helped() {
  const [vocal, guitar, beat, bass] = tracks;
  return {
    changes: [
      { text: fill(W.helpUp, vocal.name, 2), on: true },
      { text: fill(W.helpDown, beat.name, 1.5), on: true },
      { text: fill(W.helpLow, guitar.name, '−3'), on: true },
      { text: fill(W.helpAdded, vocal.name, W.softenS), on: true },
      { text: fill(W.helpAdded, bass.name, W.squash), on: false },
      { text: fill(W.helpRoom, 3), on: true },
    ],
    left: ['Felt piano'],
    level: { vocal: vocal.level + 2, beat: beat.level - 1.5 },
    chain: {
      vocal: [...vocal.chain, { name: W.softenS, on: true }],
      guitar: [...guitar.chain, { name: W.tone, on: true }],
    },
  };
}

// phone: what an upright or sideways phone shows of Mix: strips (the levels,
// and a way into the chosen track's chain) or chain (that chain as its own
// screen). Mix help is its own screen there too. A laptop shows all at once.
export function MixPlace({ state = 'levels', over, phone = 'strips' }) {
  const help = state === 'help' ? helped() : null;
  return (
    <Shell
      place="mix"
      over={over}
      bar={{
        status: W.playing,
        playing: true,
        position: '9.1',
        linePhone: fill(W.recordsTo, tracks[0].name),
      }}
    >
      <div className={cx('sb-mix', `is-${state}`, `is-phone-${phone}`)}>
        <div className="sb-mix-head">
          <p>{W.mixLine}</p>
          <span className="sb-spacer" />
          <button
            type="button"
            aria-pressed={Boolean(help) || phone === 'help-start'}
            className={cx('sb-btn sb-btn-plain', (help || phone === 'help-start') && 'is-chosen')}
          >
            {W.mixHelp}
          </button>
          <Button tone={help || phone === 'help-start' ? 'plain' : 'ink'}>{W.finish}</Button>
        </div>
        <div className="sb-mix-body" data-scroll="y">
          <ul className="sb-strips" aria-label={W.tracks} data-scroll="list">
            {tracks.map((track) => (
              <Strip
                key={track.id}
                track={track}
                chosen={!help && track.id === 'vocal'}
                level={help?.level[track.id] ?? track.level}
                was={help?.level[track.id] != null ? track.level : null}
                chain={help?.chain[track.id] ?? track.chain}
              />
            ))}
            <MasterStrip
              level={help ? -3 : 0}
              was={help ? 0 : null}
              loud={help ? '−20.6' : '−18.3'}
              loudWas="−18.3"
            />
            <li className="sb-moresign" aria-hidden="true" />
          </ul>
          {phone === 'help-start' ? (
            <MixHelpStart />
          ) : help ? (
            <MixHelpFold changes={help.changes} left={help.left} />
          ) : (
            <ChainFold track={tracks[0]} />
          )}
          <i className="sb-moresign" aria-hidden="true" />
        </div>
      </div>
    </Shell>
  );
}

function Pick({ title, hint, cost, chosen, value }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={Boolean(chosen)}
      className={cx('sb-pick', chosen && 'is-chosen')}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span className="sb-pick-words">
        <strong>{title}</strong>
        {hint && <small>{hint}</small>}
        {cost && <small>{cost}</small>}
      </span>
      {value && <Data className="sb-pick-value">{value}</Data>}
    </button>
  );
}

// Finish: a page of Mix. Loudness for where the song is going, a short list of
// things worth checking, then the export. Export itself is on the bar.
// state: ready, more (stems chosen, MP3, the More fold open), exporting, done.
// On a phone the three parts are three steps, one at a time: `step` is the one
// that shows there (loud, check, file). A laptop shows all three side by side.
export function FinishPage({ state = 'ready', step = 'loud', over }) {
  const busy = state === 'exporting';
  const done = state === 'done';
  const more = state === 'more';
  const file = `${project.name}.wav`;
  return (
    <Shell
      place="mix"
      over={over}
      bar={{
        transport: 'listen',
        status: busy ? (
          fill(W.exporting, 40)
        ) : done ? (
          W.exported
        ) : (
          <Sized laptop={W.ready} phone={fill(W.toFixCount, 1)} />
        ),
        line: busy ? W.exportingHint : done ? undefined : W.exportWhere,
        progress: busy ? 40 : undefined,
        position: '1.1',
        next: busy ? (
          <Next plain>{W.cancel}</Next>
        ) : done ? (
          <Next plain>{W.exportAgain}</Next>
        ) : (
          <Next>{W.exportButton}</Next>
        ),
      }}
    >
      <div className={cx('sb-page sb-finish', `is-${state}`)}>
        <PageHead backTo={W.placeMix} title={W.finish} line={W.finishLine} />
        {done ? (
          <div className="sb-done">
            <Stack stems={tracks.map((track) => track.stem)} className="sb-cover" />
            <div className="sb-done-words">
              <p className="sb-hint-title">{fill(W.exportedWhere, file)}</p>
              <p className="sb-poster">
                <strong>−14.0</strong> <span>{W.lufs}</span>
              </p>
              <p>
                {fill(W.exportedWhat, '3:12', W.wav, fill(W.khz, 48), fill(W.bit, 24))}{' '}
                {fill(W.peaksUnder, '−1')}
              </p>
              <p>{W.exportingHint}</p>
            </div>
          </div>
        ) : (
          <div className="sb-finish-cols" data-scroll="y" data-page="" data-step={step}>
            <Tabs
              spoken={W.finish}
              className="sb-only-phone sb-stepper"
              items={[W.loudnessFor, W.beforeExport, W.exportTitle]}
              chosen={{ loud: W.loudnessFor, check: W.beforeExport, file: W.exportTitle }[step]}
            />
            <section aria-label={W.loudnessFor} data-part="loud">
              <h2>{W.loudnessFor}</h2>
              <p className="sb-poster">
                <strong>−14</strong> <span>{W.lufs}</span>
              </p>
              <div role="radiogroup" aria-label={W.loudnessFor} className="sb-picks">
                <Pick title={W.forStreaming} hint={W.forStreamingHint} value="−14" chosen />
                <Pick title={W.forApple} hint={W.forAppleHint} value="−16" />
                <Pick title={W.forLoud} hint={W.forLoudHint} cost={W.forLoudCost} value="−9" />
                <Pick title={W.asItIs} hint={W.asItIsHint} />
              </div>
              <div className="sb-loudbar" aria-hidden="true">
                <span className="sb-loud-now" style={{ width: '38%' }} />
                <span className="sb-loud-mark is-now" style={{ left: '38%' }}>
                  {W.now}
                </span>
                <span className="sb-loud-mark is-after" style={{ left: '67%' }}>
                  {W.after}
                </span>
                <span className="sb-loud-ticks">
                  <span style={{ left: '0%' }}>−24</span>
                  <span style={{ left: '67%' }}>−14</span>
                  <span style={{ left: '100%' }}>−9</span>
                </span>
              </div>
              <p>
                {fill(W.nowAfter, '−18.3', '−14.0')} {fill(W.peaksUnder, '−1')}
              </p>
              <Switch off={busy}>{W.hearBefore}</Switch>
              <p className="sb-quiet">{W.sameLoudness}</p>
            </section>
            <section aria-label={W.beforeExport} data-part="check">
              <h2>{W.beforeExport}</h2>
              <ul className="sb-checks">
                {[W.checkStart, W.checkLoud, W.checkFiles].map((text) => (
                  <li key={text}>
                    <span className="sb-check is-ok">{W.checkOk}</span>
                    <span>{text}</span>
                  </li>
                ))}
                <li className="is-fix">
                  <span className="sb-check">{W.checkFix}</span>
                  <span>{W.checkEnd}</span>
                  <div className="sb-row">
                    <Button off={busy}>{W.ringOut}</Button>
                    <Button off={busy}>{fill(W.fadeOut, 2)}</Button>
                  </div>
                </li>
              </ul>
            </section>
            <section aria-label={W.exportTitle} data-part="file">
              <h2>{W.exportTitle}</h2>
              <div className="sb-tags">
                <button type="button" className="sb-coverbtn" aria-label={W.choosePicture}>
                  <Stack stems={tracks.map((track) => track.stem)} className="sb-cover" />
                </button>
                <label className="sb-field">
                  <span>{W.exportTitleField}</span>
                  <input type="text" defaultValue={project.name} data-made-up="" disabled={busy} />
                </label>
                <label className="sb-field">
                  <span>{W.exportArtist}</span>
                  <input type="text" defaultValue="Mara Okafor" data-made-up="" disabled={busy} />
                </label>
              </div>
              <div role="radiogroup" aria-label={W.exportWhat} className="sb-picks is-tight">
                <Pick title={W.exportSong} chosen={!more} />
                <Pick title={W.exportStems} chosen={more} />
                <Pick title={W.exportTracks} />
              </div>
              {more && (
                <div className="sb-row">
                  <Switch on>{W.withEffects}</Switch>
                  <Switch>{W.withMaster}</Switch>
                </div>
              )}
              <Choice off={busy}>{fill(W.exportRange, W.wholeSong)}</Choice>
              <div className="sb-row">
                <span className="sb-rowlabel">{W.fileType}</span>
                <Tabs
                  spoken={W.fileType}
                  items={[W.wav, W.flac, W.mp3]}
                  chosen={more ? W.mp3 : W.wav}
                />
                <button
                  type="button"
                  className="sb-btn sb-btn-clear sb-fxmore"
                  aria-expanded={more}
                  aria-label={fill(W.moreOf, W.fileType)}
                  data-anchor="file-more"
                >
                  {W.more}
                  <Caret />
                </button>
              </div>
              {more && (
                <div className="sb-row sb-filemore">
                  <Choice>{fill(W.sampleRate, fill(W.khz, 48))}</Choice>
                  <Choice>{fill(W.mp3Quality, 320)}</Choice>
                </div>
              )}
              <Switch className="sb-wide">{W.projectFile}</Switch>
              <div className="sb-paidrow">
                <Switch spoken={fill(W.paidNamed, W.keepOnline)}>{W.keepOnline}</Switch>
                <PaidLabel />
              </div>
            </section>
            <i className="sb-moresign" aria-hidden="true" />
          </div>
        )}
      </div>
    </Shell>
  );
}
