// The chosen track's effects: plain names, their usual names in small type, a few sliders,
// and More with the controls an engineer expects.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { W, fill } from '../mock/words.js';
import { GUITAR_WORDS } from '../guitar/guitarEffects.js';
import { modelBank } from '../guitar/modelStore.js';
import { RATE, dbText, oneDecimal, panText } from './format.js';
import { DIVISIONS, EFFECTS, squashAmount, squashStart } from './effects.js';
import { SOUNDS, soundById, soundChain, soundOfChain } from '../voice/sounds.js';
import { Button, Caret, Choice, Data, Fader, Meter, Pan, Switch, cx } from './ui.jsx';

const usual = (plain, name) => fill(W.withUsual, plain, name);
const percent = (v) => fill(W.percent, v);
const khz = (hz) => fill(W.khz, Number((hz / 1000).toFixed(1)));
// Only the note lengths that can be written with figures.
const TIMES = DIVISIONS.map((text, value) => ({ text, value })).filter((d) =>
  /^1\/\d+$/.test(d.text)
);

/**
 * A player's own amp in the Amp card: its file's name, how loud the file says it is, what the
 * person needs to know about it, and the way back to the built-in amp.
 */
function OwnAmp({ model, back, held, onBack }) {
  const bank = modelBank();
  const seen = useSyncExternalStore(bank.watch, () => bank.peek(model.id));
  useEffect(() => {
    bank.get(model.id);
  }, [bank, model.id]);
  const about = seen?.about;
  const khz = (hz) => Number((hz / 1000).toFixed(1));
  return (
    <>
      <div className="sb-row">
        <Data className="sb-strong">{model.name}</Data>
        {about?.loudness != null && (
          <span className="sb-quiet">{fill(GUITAR_WORDS.loudness, dbText(about.loudness))}</span>
        )}
        <span className="sb-spacer" />
        <Button tone="clear" className="sb-small" onClick={onBack}>
          {back}
        </Button>
      </div>
      {seen === null && <p className="sb-quiet">{GUITAR_WORDS.notHere}</p>}
      {seen && held && <p className="sb-quiet">{GUITAR_WORDS.nextPlay}</p>}
      {about && !about.suitsRate && (
        <p className="sb-quiet">{fill(GUITAR_WORDS.otherRate, khz(about.modelRate), khz(RATE))}</p>
      )}
    </>
  );
}

/** The button that opens a file and takes it as the person's own amp. */
function LoadAmp({ label, accept, onLoaded }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState('');
  const take = async (file) => {
    if (!file) return;
    setBusy(true);
    setTrouble('');
    try {
      const model = await modelBank().add(file, RATE);
      onLoaded({ id: model.id, name: model.name });
    } catch (error) {
      // A file that cannot be played says why in one sentence (guitar/modelFile.js).
      setTrouble(error.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="sb-row">
        <Button tone="clear" className="sb-small" off={busy} onClick={() => input.current.click()}>
          {busy ? GUITAR_WORDS.reading : label}
        </Button>
        <input
          ref={input}
          type="file"
          accept={accept}
          hidden
          aria-label={label}
          onChange={(e) => {
            take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {trouble && (
        <p className="sb-quiet sb-warn" role="alert">
          {trouble}
        </p>
      )}
    </>
  );
}

function controls(fx, v, set, { openMenu, pulling, held }) {
  const amount = (value, to, max = 100) => (
    <Fader
      label={W.amount}
      spoken={fill(W.amountOf, EFFECTS[fx].name)}
      value={value}
      max={max}
      text={percent(value)}
      onChange={to}
    />
  );
  const fader = (label, key, min, max, step, text) => (
    <Fader
      label={label}
      value={v[key]}
      min={min}
      max={max}
      step={step}
      text={text(v[key])}
      onChange={(value) => set(key, value)}
    />
  );
  // An effect that brings its own controls (the guitar's amp and cabinet).
  const shows = (v.model && EFFECTS[fx]?.own) || EFFECTS[fx]?.shows;
  if (shows) {
    const reads = {
      ten: (x) => String(Number(x.toFixed(1))),
      db: dbText,
      part: (x) => percent(Math.round(x * 100)),
    };
    const draw = (list) =>
      list?.length ? (
        <>
          {list.map((item) => {
            const value = v[item.key] ?? EFFECTS[fx].start[item.key] ?? item.def;
            if (item.kind === 'load') {
              return (
                <LoadAmp
                  key={item.key}
                  label={item.label}
                  accept={item.accept}
                  onLoaded={(model) => set(item.key, model)}
                />
              );
            }
            if (item.kind === 'own') {
              return (
                <OwnAmp
                  key={item.key}
                  model={value}
                  back={item.back}
                  held={held}
                  onBack={() => set(item.key, null)}
                />
              );
            }
            return item.kind === 'choice' ? (
              <Choice
                key={item.key}
                spoken={`${item.label}: ${item.choices[value]}`}
                onClick={(e) =>
                  openMenu(e.currentTarget, {
                    label: item.label,
                    items: item.choices.map((text, at) => ({
                      text,
                      chosen: at === value,
                      act: () => set(item.key, at),
                    })),
                  })
                }
              >
                {item.choices[value]}
              </Choice>
            ) : (
              <Fader
                key={item.key}
                label={item.label}
                value={value}
                min={item.min}
                max={item.max}
                step={item.step}
                text={reads[item.as](value)}
                onChange={(next) => set(item.key, next)}
              />
            );
          })}
        </>
      ) : null;
    return { main: draw(shows.main), more: draw(shows.more) };
  }
  switch (fx) {
    case 'autoPitch':
      return {
        main: amount(v.amount, (a) => set('amount', a)),
        more: fader(W.speed, 'speed', 0, 100, 1, percent),
      };
    case 'cleanUp':
      return {
        main: (
          <Switch
            on={Boolean(v.cutRumble)}
            className="sb-small"
            onChange={(on) => set('cutRumble', on ? 1 : 0)}
          >
            {W.cutRumble}
          </Switch>
        ),
        more: fader(usual(W.fxStartsAt, W.usualThreshold), 'startsAt', -70, -20, 1, dbText),
      };
    case 'tone':
      return {
        main: (
          <div className="sb-three-up">
            {fader(W.low, 'low', -12, 12, 0.5, dbText)}
            {fader(W.mid, 'mid', -12, 12, 0.5, dbText)}
            {fader(W.high, 'high', -12, 12, 0.5, dbText)}
          </div>
        ),
        more: (
          <div className="sb-three-up">
            {fader(W.fxLowBelow, 'lowBelow', 40, 400, 10, (x) => fill(W.hz, x))}
            {fader(W.fxMidAt, 'midAt', 200, 5000, 100, khz)}
            {fader(W.fxHighAbove, 'highAbove', 2000, 12000, 500, khz)}
          </div>
        ),
      };
    case 'squash':
      return {
        main: (
          <>
            {amount(squashAmount(v), (a) => set('startsAt', squashStart(a)))}
            <div className="sb-squashmeter">
              <Meter
                upright={false}
                spoken={fill(W.squashMeter, oneDecimal(pulling))}
                value={Math.min(1, pulling / 12)}
                className="sb-pull"
              />
              <span>{fill(W.squashMeter, oneDecimal(pulling))}</span>
            </div>
          </>
        ),
        more: (
          <>
            {fader(usual(W.fxStartsAt, W.usualThreshold), 'startsAt', -48, 0, 1, dbText)}
            {fader(usual(W.fxHowMuch, W.usualRatio), 'ratio', 1, 10, 0.5, (x) =>
              fill(W.ratioValue, Number(x.toFixed(1)))
            )}
            {fader(usual(W.fxHowFast, W.usualAttack), 'attack', 1, 100, 1, (x) => fill(W.ms, x))}
            {fader(usual(W.fxLetsGo, W.usualRelease), 'release', 20, 1000, 10, (x) =>
              fill(W.ms, x)
            )}
          </>
        ),
      };
    case 'echo': {
      const time = TIMES.find((t) => t.value === v.division)?.text ?? DIVISIONS[v.division];
      return {
        main: (
          <>
            {amount(v.amount, (a) => set('amount', a))}
            <Choice
              onClick={(e) =>
                openMenu(e.currentTarget, {
                  label: W.echo,
                  items: TIMES.map((t) => ({
                    text: t.text,
                    chosen: t.value === v.division,
                    act: () => set('division', t.value),
                  })),
                })
              }
            >
              {fill(W.fxTimeValue, time)}
            </Choice>
            {fader(W.fxRepeats, 'repeats', 1, 8, 1, String)}
          </>
        ),
      };
    }
    case 'reverb':
      return {
        main: (
          <div className="sb-two-up">
            {amount(v.amount, (a) => set('amount', a))}
            {fader(W.length, 'length', 0.2, 6, 0.1, (x) => fill(W.seconds, x.toFixed(1)))}
          </div>
        ),
      };
    case 'softenS':
    case 'widen':
      return { main: amount(v.amount, (a) => set('amount', a)) };
    default:
      // Not known here: its name and switch only, no control that does nothing.
      return {};
  }
}

function Effect({ effect, index, count, open, onOpen, onToggle, onMove, ...rest }) {
  const spec = EFFECTS[effect.fx] ?? { name: effect.fx };
  const { main, more } = controls(effect.fx, effect.values, rest.set, rest);
  const grip = {
    onKeyDown: (e) => {
      const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!by) return;
      e.preventDefault();
      onMove(index, index + by);
    },
    draggable: true,
    onDragStart: (e) => e.dataTransfer.setData('text/sattari-effect', String(index)),
  };
  return (
    <li
      className={cx('sb-effect', effect.on ? 'is-on' : 'is-off')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const from = e.dataTransfer.getData('text/sattari-effect');
        if (from !== '') onMove(Number(from), index);
      }}
    >
      <div className="sb-effect-head">
        <button
          type="button"
          className="sb-grip"
          disabled={count < 2}
          aria-label={fill(W.moveEffect, spec.name)}
          {...grip}
        >
          <svg viewBox="0 0 10 16" aria-hidden="true">
            <path d="M1 1h3v3H1zM6 1h3v3H6zM1 6.5h3v3H1zM6 6.5h3v3H6zM1 12h3v3H1zM6 12h3v3H6z" />
          </svg>
        </button>
        <Switch
          on={effect.on}
          className="sb-fx"
          spoken={fill(effect.on ? W.effectOn : W.effectOff, spec.name)}
          onChange={onToggle}
        >
          {spec.name}
        </Switch>
        {spec.usual && <small className="sb-usual">{fill(W.usual, spec.usual)}</small>}
        <span className="sb-spacer" />
        {effect.on && more && (
          <button
            type="button"
            className="sb-btn sb-btn-clear sb-small sb-fxmore"
            aria-expanded={open}
            aria-label={fill(W.moreOf, spec.name)}
            onClick={onOpen}
          >
            {W.more}
            <Caret />
          </button>
        )}
      </div>
      {effect.on && main && <div className="sb-effect-controls">{main}</div>}
      {effect.on && open && more && <div className="sb-effect-more">{more}</div>}
    </li>
  );
}

/** A voice's sound by name; "Sound" for a chain built by hand that had none. */
const soundName = (track) =>
  soundById(track.chain.find((e) => e.from)?.from)?.name ??
  track.sound ??
  soundById(soundOfChain(track.chain))?.name ??
  W.soundMenu;

export function ChainFold({ track, readings, held, edit, openMenu, onAdd }) {
  const [open, setOpen] = useState({});
  const change = (fn, key) =>
    edit((s) => fn(s.tracks.find((t) => t.id === track.id)), key && `${track.id}:${key}`);
  return (
    <aside
      className={cx('sb-side', `stem-${track.stem}`)}
      aria-label={fill(W.chainOf, track.name)}
      data-scroll="y"
    >
      <div className="sb-side-head">
        <h2>
          <Data>{track.name}</Data>
        </h2>
        {track.stem === 'vox' ? (
          <Choice
            spoken={fill(W.soundSpoken, track.name, soundName(track))}
            onClick={(e) =>
              openMenu(e.currentTarget, {
                label: W.soundMenu,
                items: SOUNDS.map((s) => ({
                  text: s.name,
                  hint: s.hint,
                  paid: s.paid,
                  chosen: s.id === soundOfChain(track.chain),
                  act: () => change((t) => (t.chain = soundChain(s.id, t.chain))),
                })),
              })
            }
          >
            {fill(W.sound, soundName(track))}
          </Choice>
        ) : (
          track.sound && (
            <Choice off spoken={fill(W.soundSpoken, track.name, track.sound)}>
              {fill(W.sound, track.sound)}
            </Choice>
          )
        )}
      </div>
      <Pan
        spoken={fill(W.leftRightOf, track.name)}
        value={track.pan}
        text={panText(track.pan)}
        className="sb-only-phone"
        onChange={(pan) => change((t) => (t.pan = pan), 'pan')}
      />
      <ol className="sb-effects">
        {track.chain.map((effect, index) => (
          <Effect
            key={effect.id}
            effect={effect}
            index={index}
            count={track.chain.length}
            open={Boolean(open[effect.id])}
            onOpen={() => setOpen((o) => ({ ...o, [effect.id]: !o[effect.id] }))}
            onToggle={(on) => change((t) => (t.chain[index].on = on))}
            onMove={(from, to) => {
              if (to < 0 || to >= track.chain.length || from === to) return;
              change((t) => t.chain.splice(to, 0, ...t.chain.splice(from, 1)));
            }}
            set={(key, value) =>
              change((t) => (t.chain[index].values[key] = value), `${effect.id}:${key}`)
            }
            openMenu={openMenu}
            held={held}
            pulling={Math.max(0, readings?.[`${effect.id}:comp`] ?? 0)}
          />
        ))}
      </ol>
      <div className="sb-row">
        <Button
          spoken={fill(W.addEffectSpoken, track.name)}
          onClick={(e) => onAdd(e.currentTarget)}
        >
          {W.addEffect}
        </Button>
      </div>
      <p className="sb-quiet">{W.chainOrderHint}</p>
      <i className="sb-moresign" aria-hidden="true" />
    </aside>
  );
}
