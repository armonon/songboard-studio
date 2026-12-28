// Pads and steps.
import { useState } from 'react';
import { Button, Data, Fader, Switch, Tabs, cx, drag, roving } from '../shell/ui.jsx';
import { W, fill, PAD_WORDS } from '../shell/words.js';
import { PAD_KEYS } from '../instruments/instrumentProtocol.js';
import {
  BAR_STEPS,
  HARD,
  LETTERS,
  PAD_ORDER,
  STEP_BEATS,
  isSoft,
  isEmptyVariation,
} from './project.js';

export const padLabel = (track, pad) => {
  if (track.slices) return fill(W.slice, pad + 1);
  const { sound } = track.pads[pad];
  return PAD_WORDS[sound === null ? pad : sound % 16];
};

// A pad plays on press. Enter and Space press it too (a click with no pointer behind it).
export function Pads({ track, chosen, lit, showKeys, onPress, stem }) {
  return (
    <div
      className={cx('sb-pads', stem && `stem-${stem}`, track.slices && 'is-sliced')}
      role="group"
      aria-label={W.pads}
      onKeyDown={roving}
    >
      {PAD_ORDER.map((i) => (
        <button
          type="button"
          key={i}
          tabIndex={i === chosen ? 0 : -1}
          aria-pressed={i === chosen}
          aria-label={
            track.slices ? fill(W.sliceOf, i + 1) : fill(W.padName, padLabel(track, i), i + 1)
          }
          disabled={track.slices && !track.slices[i]}
          className={cx('sb-pad', i === chosen && 'is-chosen', lit.has(i) && 'is-hit')}
          style={{ touchAction: 'none' }}
          onPointerDown={(e) => e.button === 0 && onPress(i)}
          onClick={(e) => e.detail === 0 && onPress(i)}
        >
          {showKeys && !track.slices && <Data className="sb-pad-key">{PAD_KEYS[i]}</Data>}
          <span className="sb-pad-name">{padLabel(track, i)}</span>
        </button>
      ))}
    </div>
  );
}

const stepClass = (cell, i, now) =>
  cx(
    'sb-step',
    cell && 'is-on',
    cell && isSoft(cell.v) && 'is-soft',
    Math.floor(i / 4) % 2 === 1 && 'is-alt',
    i === now && 'is-now'
  );

// A press puts a hit in or takes it out; dragging up or down sets how hard it lands.
function Step({ cell, index, now, label, tab, dense, onToggle, onHard }) {
  const press = (event) => {
    if (event.button !== 0) return;
    const from = event.clientY;
    const start = cell?.v ?? HARD;
    let moved = false;
    drag(
      event,
      (e) => {
        if (!moved && Math.abs(e.clientY - from) < 5) return;
        moved = true;
        onHard(start + (from - e.clientY) / 80);
      },
      (e) => {
        if (!moved && e.type === 'pointerup') onToggle();
      }
    );
  };
  return (
    <button
      type="button"
      tabIndex={tab ? 0 : -1}
      aria-pressed={Boolean(cell)}
      aria-label={label}
      data-dense={dense ? '' : undefined}
      className={stepClass(cell, index, now)}
      style={{ touchAction: 'none' }}
      onPointerDown={press}
      onClick={(e) => e.detail === 0 && onToggle()}
    />
  );
}

const stepLabel = (cell, name, i) => fill(cell ? W.stepOn : W.stepOff, name, i + 1);

export function BeatView(props) {
  const { track, ui, lit, now, onPress, onStep, onHardness, onUi } = props;
  const variation = track.variations[track.chosen];
  const bar = Math.min(ui.bar, variation.bars - 1);
  const first = bar * BAR_STEPS;
  const chosen = ui.pad;
  const name = padLabel(track, chosen);
  const row = (pad) => variation.cells[pad].slice(first, first + BAR_STEPS);
  const empty = isEmptyVariation(variation);
  const to = bar + 1 < variation.bars ? bar + 1 : bar - 1;
  const [tab, setTab] = useState([chosen, 0]);
  const cursor = PAD_ORDER.includes(tab[0]) ? tab : [chosen, 0];

  return (
    <div className={cx('sb-beat stem-drm', ui.hard && 'is-hard')}>
      <div className="sb-beat-pads">
        <Pads track={track} chosen={chosen} lit={lit} showKeys={ui.padKeys} onPress={onPress} />
        <div className="sb-padcard" role="group" aria-label={fill(W.padName, name, chosen + 1)}>
          <p className="sb-strong">{name}</p>
          <Fader
            label={W.level}
            spoken={fill(W.levelOf, name)}
            value={track.pads[chosen].level}
            min={-24}
            max={6}
            step={0.5}
            text={fill(W.levelDb, track.pads[chosen].level.toFixed(1).replace('-', '−'))}
            onChange={(level) => props.onPad(chosen, { level })}
          />
          <Fader
            label={W.tune}
            value={track.pads[chosen].tune}
            min={-12}
            max={12}
            text={String(track.pads[chosen].tune).replace('-', '−')}
            onChange={(tune) => props.onPad(chosen, { tune })}
          />
          <button
            type="button"
            aria-haspopup="listbox"
            className="sb-btn sb-choice sb-btn-plain"
            disabled={Boolean(track.slices)}
            onClick={(e) => props.onSwap(e.currentTarget)}
          >
            <span>{W.swapSound}</span>
            <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
              <path d="M0 0h10L5 6z" />
            </svg>
          </button>
        </div>
      </div>
      <div className="sb-beat-side">
        <div className="sb-beat-top">
          <Tabs
            spoken={W.variations}
            className="sb-letters"
            items={LETTERS.map((letter, i) => ({
              key: i,
              label: <Data>{letter}</Data>,
              spoken: fill(W.variationN, letter),
            }))}
            chosen={track.chosen}
            onChoose={props.onVariation}
          />
          <Tabs
            spoken={W.barsRuler}
            items={Array.from({ length: variation.bars }, (_, i) => ({
              key: i,
              label: fill(W.barN, i + 1),
            }))}
            chosen={bar}
            onChoose={(value) => onUi({ bar: value })}
          />
          <Button
            className="sb-tool-extra"
            off={variation.bars < 2}
            onClick={() => props.onCopyBar(bar, to)}
          >
            {fill(W.copyBar, bar + 1, variation.bars < 2 ? 2 : to + 1)}
          </Button>
        </div>
        <div className="sb-beatmap" role="img" aria-label={fill(W.wholeBeat, bar + 1)}>
          {PAD_ORDER.map((pad) => (
            <div key={pad} className={cx('sb-maprow', pad === chosen && 'is-chosen')}>
              {row(pad).map((cell, i) => (
                <span
                  key={i}
                  className={cx(
                    cell && 'is-on',
                    Math.floor(i / 4) % 2 === 1 && 'is-alt',
                    i === now && 'is-now'
                  )}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="sb-steps" role="group" aria-label={W.steps} onKeyDown={roving}>
          <div className="sb-stepruler" aria-hidden="true">
            <span />
            <div className="sb-stepcells">
              {Array.from({ length: BAR_STEPS }, (_, i) => (
                <span key={i} className={cx(i % 4 === 0 && 'is-beat', i === now && 'is-now')}>
                  {i + 1}
                </span>
              ))}
            </div>
          </div>
          {PAD_ORDER.map((pad) => (
            <div key={pad} className={cx('sb-steprow', pad === chosen && 'is-chosen')}>
              <span className="sb-step-name">{padLabel(track, pad)}</span>
              <div className="sb-stepcells">
                {row(pad).map((cell, i) => (
                  <Step
                    key={i}
                    cell={cell}
                    index={i}
                    now={now}
                    dense
                    tab={cursor[0] === pad && cursor[1] === i}
                    label={stepLabel(cell, padLabel(track, pad), i)}
                    onToggle={() => {
                      setTab([pad, i]);
                      onStep(pad, first + i);
                    }}
                    onHard={(v) => onHardness(pad, first + i, v)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="sb-stepsfor">{fill(W.stepsFor, name)}</p>
        <div
          className="sb-onesteps"
          role="group"
          aria-label={fill(W.stepsFor, name)}
          onKeyDown={roving}
        >
          {row(chosen).map((cell, i) => (
            <Step
              key={i}
              cell={cell}
              index={i}
              now={now}
              tab={i === 0}
              label={stepLabel(cell, name, i)}
              onToggle={() => onStep(chosen, first + i)}
              onHard={(v) => onHardness(chosen, first + i, v)}
            />
          ))}
        </div>
        {ui.hard && (
          <HardLane
            name={name}
            cells={row(chosen)}
            onHard={(i, v) => onHardness(chosen, first + i, v)}
          />
        )}
        <div className="sb-beat-foot">
          <Switch on={ui.padKeys} className="sb-padkeys" onChange={(padKeys) => onUi({ padKeys })}>
            {W.padKeys}
          </Switch>
          <Switch on={ui.hard} className="sb-hardswitch" onChange={(hard) => onUi({ hard })}>
            {W.howHard}
          </Switch>
          {empty && !track.slices && <Button onClick={props.onBringBack}>{W.bringBack}</Button>}
          <p>{ui.hard ? W.howHardHint : empty ? W.emptyPattern : W.beatHint}</p>
        </div>
      </div>
    </div>
  );
}

function HardLane({ name, cells, onHard }) {
  const first = cells.findIndex(Boolean);
  const press = (event, i) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (e) => onHard(i, (box.bottom - e.clientY) / box.height);
    event.currentTarget.focus();
    at(event);
    drag(event, at);
  };
  const keys = (event, i, value) => {
    const by = { ArrowUp: 0.05, ArrowDown: -0.05, PageUp: 0.2, PageDown: -0.2 }[event.key];
    if (!by) return;
    event.preventDefault();
    event.stopPropagation();
    onHard(i, value + by);
  };
  return (
    <div className="sb-hard" role="group" aria-label={fill(W.howHardOf, name)} onKeyDown={roving}>
      <span className="sb-step-name">{W.howHard}</span>
      <div className="sb-stepcells">
        {cells.map((cell, i) =>
          cell ? (
            <button
              type="button"
              key={i}
              role="slider"
              tabIndex={i === first ? 0 : -1}
              aria-label={fill(W.hardStep, i + 1)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(cell.v * 100)}
              aria-valuetext={fill(W.percent, Math.round(cell.v * 100))}
              aria-orientation="vertical"
              className="sb-hardbar"
              style={{ '--part': cell.v, touchAction: 'none' }}
              onPointerDown={(e) => press(e, i)}
              onKeyDown={(e) => keys(e, i, cell.v)}
            />
          ) : (
            <span key={i} />
          )
        )}
      </div>
    </div>
  );
}

export const stepsPerBeat = 1 / STEP_BEATS;
