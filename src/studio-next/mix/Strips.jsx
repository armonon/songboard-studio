// A strip for every track, and the master.
import { W, fill } from '../mock/words.js';
import { dbText, minus, oneDecimal, panText } from './format.js';
import { EFFECTS } from './effects.js';
import { toDb } from './render.js';
import { Data, Fader, Meter, Pan, Switch, cx } from './ui.jsx';

export const LEVEL_MIN = -48;
export const LEVEL_MAX = 6;
const SCALE = ['+6', '0', '−12', '−24', '−48'];
const onMeter = (gain) =>
  Math.max(0, Math.min(1, (toDb(gain) - LEVEL_MIN) / (LEVEL_MAX - LEVEL_MIN)));

function Level({ spoken, meterSpoken, value, peak, onChange }) {
  return (
    <div className="sb-strip-level">
      <div className="sb-dbscale" aria-hidden="true">
        {SCALE.map((mark) => (
          <span key={mark}>{mark}</span>
        ))}
      </div>
      <Fader
        upright
        spoken={spoken}
        value={value}
        min={LEVEL_MIN}
        max={LEVEL_MAX}
        step={0.5}
        text={dbText(value)}
        className="sb-levelfader"
        onChange={onChange}
      />
      <Meter spoken={meterSpoken} value={onMeter(peak)} over={peak >= 1} />
    </div>
  );
}

export function Strip({ track, chosen, was, peak, onChoose, onChange, onToggle }) {
  const on = track.chain.filter((effect) => effect.on).length;
  const moved = was != null && Math.abs(was - track.level) > 0.05;
  return (
    <li className={cx('sb-strip', `stem-${track.stem}`, chosen && 'is-chosen')}>
      <button
        type="button"
        className="sb-strip-name"
        aria-pressed={chosen}
        aria-label={fill(W.trackNamed, track.name, track.kind)}
        onClick={onChoose}
      >
        <Data>{track.name}</Data>
        <small>{track.kind}</small>
      </button>
      <Pan
        spoken={fill(W.leftRightOf, track.name)}
        value={track.pan}
        text={panText(track.pan)}
        className="sb-strip-pan"
        onChange={(pan) => onChange('pan', pan)}
      />
      <Level
        spoken={fill(W.levelOf, track.name)}
        meterSpoken={fill(W.loudnessOf, track.name)}
        value={track.level}
        peak={peak}
        onChange={(level) => onChange('level', level)}
      />
      <p className="sb-was">{moved ? fill(W.was, dbText(was)) : null}</p>
      <div className="sb-strip-switches">
        <Switch
          className="sb-small"
          on={track.mute}
          spoken={fill(W.muteOf, track.name)}
          onChange={(v) => onChange('mute', v)}
        >
          {W.mute}
        </Switch>
        <Switch
          className="sb-small"
          on={track.solo}
          spoken={fill(W.soloOf, track.name)}
          onChange={(v) => onChange('solo', v)}
        >
          {W.solo}
        </Switch>
      </div>
      <ul className="sb-strip-chain" aria-label={fill(W.chainOf, track.name)}>
        {track.chain.map((effect) => {
          const name = EFFECTS[effect.fx]?.name ?? effect.fx;
          return (
            <li key={effect.id}>
              <Switch
                on={effect.on}
                className="sb-small sb-fx"
                spoken={fill(effect.on ? W.effectOn : W.effectOff, name)}
                onChange={(v) => onToggle(effect.id, v)}
              >
                {name}
              </Switch>
            </li>
          );
        })}
      </ul>
      <p className="sb-strip-count">{fill(W.effectsOn, on, track.chain.length)}</p>
    </li>
  );
}

export function MasterStrip({ level, was, loud, loudWas, peak, onChange }) {
  const lufs = (value) => (value == null || value < -99 ? '−' : minus(oneDecimal(value)));
  const moved = was != null && Math.abs(was - level) > 0.05;
  return (
    <li className="sb-strip sb-strip-master">
      <div className="sb-strip-name">
        <span>{W.master}</span>
        <small>{fill(W.loudnessNow, lufs(loud))}</small>
      </div>
      <span className="sb-strip-pan" aria-hidden="true" />
      <Level
        spoken={W.masterLevel}
        meterSpoken={fill(W.loudnessSpoken, lufs(loud))}
        value={level}
        peak={peak}
        onChange={onChange}
      />
      <p className="sb-was">
        {moved ? `${fill(W.was, dbText(was))}, ${fill(W.loudnessNow, lufs(loudWas))}` : null}
      </p>
    </li>
  );
}
