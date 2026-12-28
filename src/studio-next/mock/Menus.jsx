// Every menu, drawn open. A menu sits under the control that opened it (the
// mock's harness places it; the app does the same) and the screen behind it
// cannot be used until it closes. On a phone a menu is a sheet from the bottom.
import { W, fill } from './words.js';
import { keyNames, tracks, typedEffect } from './data.js';
import { HearCard, ListeningCard } from './RecordPlace.jsx';
import { Button, Choice, Data, Fader, PaidLabel, Switch, cx } from './ui.jsx';

const vocal = tracks[0].name;

// items: { text, hint, chosen (a dot: the one in use), paid, stem (a colour
// chip), plain (an action, no dot), off }. A string is a heading.
// On a phone a menu or a sheet says what it is and has Close in sight.
function SheetHead({ title }) {
  return (
    <div className="sb-sheet-head">
      <strong>{title}</strong>
      <Button className="sb-sheet-close">{W.close}</Button>
    </div>
  );
}

function Menu({ from, label, items, children, wide }) {
  const first = items.findIndex((item) => typeof item !== 'string' && !item.off);
  return (
    <div className="sb-scrim is-menu">
      <div
        className={cx('sb-menu', wide && 'is-wide')}
        role="menu"
        aria-label={label}
        data-for={from}
        data-roving=""
        data-scroll="list"
      >
        <SheetHead title={label} />
        {children}
        {items.map((item, i) =>
          typeof item === 'string' ? (
            <p key={i} className="sb-menu-head">
              {item}
            </p>
          ) : (
            <button
              type="button"
              key={i}
              role={item.plain ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.plain ? undefined : Boolean(item.chosen)}
              disabled={item.off}
              tabIndex={i === first ? 0 : -1}
              className={cx('sb-btn sb-btn-clear sb-menuitem', item.stem && `stem-${item.stem}`)}
            >
              {item.stem && <span className="sb-chip" aria-hidden="true" />}
              {!item.plain && !item.stem && (
                <span className={cx('sb-dot', item.chosen && 'is-full')} aria-hidden="true" />
              )}
              <span className="sb-menuitem-words">
                <span>{item.text}</span>
                {item.hint && <small>{item.hint}</small>}
              </span>
              {item.paid && <PaidLabel />}
            </button>
          )
        )}
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

// Sound: one press changes how the track sounds. Each is a chain of effects
// that Mix shows and lets you change.
export function SoundMenu() {
  return (
    <Menu
      from="sound"
      label={W.soundMenu}
      items={[
        { text: W.cleanVocal, hint: W.cleanVocalHint, chosen: true },
        { text: W.warmVocal, hint: W.warmVocalHint },
        { text: W.brightVocal, hint: W.brightVocalHint },
        { text: W.bigRoom, hint: W.bigRoomHint },
        { text: W.telephone, hint: W.telephoneHint, paid: true },
        { text: W.noEffects, hint: W.noEffectsHint },
        W.soundMenuMore,
        { text: W.seeInMix, plain: true },
        { text: W.saveSound, plain: true },
      ]}
    />
  );
}

export function CountInMenu() {
  return (
    <Menu
      from="count-in"
      label={W.countInSetting}
      items={[
        { text: W.off },
        { text: W.oneBar, chosen: true },
        { text: fill(W.bars, 2) },
        W.countInWhen,
        { text: W.countInRecording, hint: W.countInRecordingHint, chosen: true },
        { text: W.countInAlways },
      ]}
    />
  );
}

// More, on a phone and a narrow window: everything the header and the bar had
// no room for. Nothing lives only here on a laptop.
export function MoreMenu() {
  return (
    <Menu
      from="more"
      label={W.more}
      items={[
        { text: W.redo, plain: true, off: true },
        { text: W.toStart, plain: true },
        { text: fill(W.countIn, W.oneBar), plain: true },
        { text: W.loop, hint: W.loopOffHint, plain: true },
        { text: W.tapTempoLong, plain: true },
        W.modes,
        { text: W.modePlay, plain: true },
        { text: W.modeArrange, plain: true },
        { text: W.settings, plain: true },
      ]}
    />
  );
}

export function ProjectMenu() {
  return (
    <Menu
      from="project"
      label={W.projectMenu}
      items={[
        { text: W.renameProject, plain: true },
        { text: W.saveCopy, plain: true },
        { text: W.earlierVersions, hint: W.earlierVersionsHint, plain: true },
        { text: W.keepOnline, plain: true, paid: true },
        W.projectMenuOther,
        { text: W.newProject, plain: true },
        { text: W.openProject, plain: true },
        { text: W.bringIn, plain: true },
      ]}
    />
  );
}

// + Track: the kind decides the colour, the input and the sound it starts with.
export function TrackKindMenu() {
  return (
    <Menu
      from="track-kind"
      label={W.addTrackSpoken}
      items={[
        W.kindHead,
        { text: W.voice, hint: W.kindVoiceHint, stem: 'vox' },
        { text: W.guitar, hint: W.kindGuitarHint, stem: 'gtr' },
        { text: W.bass, hint: W.kindBassHint, stem: 'bas' },
        { text: W.keys, hint: W.kindKeysHint, stem: 'key' },
        { text: W.beat, hint: W.kindBeatHint, stem: 'drm' },
        { text: W.kindOther, hint: W.kindOtherHint, stem: 'oth' },
      ]}
    />
  );
}

// The chosen track's own menu: its name in the panel opens it.
export function TrackMenu() {
  return (
    <Menu
      from="track"
      label={fill(W.trackMenu, vocal)}
      items={[
        { text: W.renameTrack, plain: true },
        { text: W.changeKind, hint: W.changeKindHint, plain: true },
        { text: W.duplicateTrack, plain: true },
        { text: W.deleteTrack, hint: W.deleteTrackHint, plain: true },
      ]}
    />
  );
}

// Key: the header's key opens it. None is a real choice, and so is "find it".
export function KeyMenu() {
  return (
    <Menu
      from="key"
      label={W.key}
      wide
      items={[
        { text: W.keyNoneChoice, hint: W.keyNoneHint, chosen: true },
        { text: W.keyFind, hint: W.keyFindHint },
        W.keyPick,
      ]}
    >
      <div className="sb-keygrid" role="group" aria-label={W.keyPick}>
        {keyNames.map((name) => (
          <Button key={name} className="sb-small">
            <Data>{name}</Data>
          </Button>
        ))}
        <button
          type="button"
          aria-pressed="true"
          className="sb-btn sb-btn-plain sb-small is-chosen"
        >
          {W.minor}
        </button>
        <Button className="sb-small">{W.major}</Button>
      </div>
    </Menu>
  );
}

// + Effect: found by its plain name or its usual one. Here "comp" has been typed.
export function EffectMenu() {
  return (
    <Menu
      from="effect"
      label={fill(W.addEffectSpoken, vocal)}
      wide
      items={[
        { text: fill(W.withUsual, W.squash, W.usualSquash), hint: W.fxSquashHint, plain: true },
        W.effectAll,
        { text: fill(W.withUsual, W.tone, W.usualTone), plain: true },
        { text: fill(W.withUsual, W.echo, W.usualEcho), plain: true },
        { text: W.reverb, plain: true },
        { text: fill(W.withUsual, W.softenS, W.usualSoftenS), plain: true },
        { text: fill(W.withUsual, W.cleanUp, W.usualCleanUp), plain: true },
        { text: fill(W.withUsual, W.widen, W.usualWiden), plain: true, paid: true },
      ]}
    >
      <input
        type="search"
        className="sb-search"
        aria-label={W.effectSearch}
        placeholder={W.effectSearch}
        defaultValue={typedEffect}
        data-made-up=""
      />
      <p className="sb-menu-head">{fill(W.effectFound, 1)}</p>
    </Menu>
  );
}

// Phone only: what the laptop shows beside the input meter. The singer's own
// mix, and what the microphone and the way of listening mean for timing.
export function HearSheet() {
  return (
    <div className="sb-scrim is-menu">
      <div
        className="sb-menu sb-sheet"
        role="dialog"
        aria-label={W.whatIHear}
        data-for="hear"
        data-scroll="list"
      >
        <SheetHead title={W.whatIHear} />
        <HearCard hear />
        <ListeningCard kind="quick" />
        <Button tone="ink" wide>
          {W.done}
        </Button>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

// Phone only: what More beside File type holds.
export function FileMoreSheet() {
  return (
    <div className="sb-scrim is-menu">
      <div
        className="sb-menu sb-sheet"
        role="dialog"
        aria-label={fill(W.moreOf, W.fileType)}
        data-for="file-more"
        data-scroll="list"
      >
        <SheetHead title={W.fileType} />
        <Choice>{fill(W.sampleRate, fill(W.khz, 48))}</Choice>
        <Choice>{fill(W.mp3Quality, 320)}</Choice>
        <Button tone="ink" wide>
          {W.done}
        </Button>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

const db = (value) => fill(W.levelDb, value.toFixed(1).replace('-', '−'));

// Phone only: one effect of a chain, opened with its More. On a laptop these
// controls sit under the effect in the chain.
export function EffectSheet() {
  return (
    <div className="sb-scrim is-menu">
      <div
        className="sb-menu sb-sheet stem-vox"
        role="dialog"
        aria-label={W.tone}
        data-for="effect-more"
        data-scroll="list"
      >
        <SheetHead title={fill(W.withUsual, W.tone, W.usualTone)} />
        <Switch on className="sb-fx" spoken={fill(W.effectOn, W.tone)}>
          {W.tone}
        </Switch>
        <Fader label={W.low} value={-2} min={-12} max={12} text={db(-2)} />
        <Fader label={W.mid} value={0} min={-12} max={12} text={db(0)} />
        <Fader label={W.high} value={1.5} min={-12} max={12} text={db(1.5)} />
        <Fader label={W.fxLowBelow} value={120} min={40} max={400} text={fill(W.hz, 120)} />
        <Fader label={W.fxMidAt} value={1.2} min={0.2} max={5} text={fill(W.khz, '1.2')} />
        <Fader label={W.fxHighAbove} value={6} min={2} max={12} text={fill(W.khz, 6)} />
        <Button tone="ink" wide>
          {W.done}
        </Button>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

// Phone only: what Mix help's More holds. On a laptop it is in the side panel.
export function HelpMoreSheet() {
  const [vocal, guitar, beat] = tracks;
  return (
    <div className="sb-scrim is-menu">
      <div
        className="sb-menu sb-sheet"
        role="dialog"
        aria-label={W.mixHelp}
        data-for="help-more"
        data-scroll="list"
      >
        <SheetHead title={W.mixHelp} />
        <p>
          {fill(W.helpLeft, tracks[4].name)} {W.helpLeftHow}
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
            {fill(W.heardAs, beat.name, W.heardDrums)},{' '}
            {fill(W.heardAs, guitar.name, W.heardGuitar)}
          </p>
          <Button spoken={W.changeHeard}>{W.change}</Button>
        </div>
        <p className="sb-quiet">
          {W.sameLoudness} {W.listenAgainHow}
        </p>
        <Button tone="ink" wide>
          {W.done}
        </Button>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

// Phone only: what More in Make holds. Everything the laptop shows in the row
// of tools and in the chosen pad's card.
export function MakeMoreMenu() {
  return (
    <Menu
      from="make-more"
      label={W.more}
      items={[
        { text: W.swing, plain: true },
        { text: fill(W.snap, W.sixteenth), plain: true },
        { text: W.tidyTiming, plain: true },
        { text: fill(W.copyBar, 1, 2), plain: true },
        { text: W.howHard, plain: true },
        { text: W.padKeys, plain: true },
        { text: W.chop, plain: true },
        { text: W.clear, plain: true },
        W.kick,
        { text: W.level, plain: true },
        { text: W.tune, plain: true },
        { text: W.swapSound, plain: true },
      ]}
    />
  );
}
