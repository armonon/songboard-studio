// The Record place as the approved pictures draw it (mock/RecordPlace.jsx), with what it
// shows in `v` and what it can do in `on`. A control whose handler is missing is outlined.
import { Button, Caret, Choice, Data, Fader, Icon, Switch, cx } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';
import { Meter, Wave } from './parts.jsx';

/** The bar numbers. A drag across them, or the arrow keys, sets the loop. */
function Ruler({ v, onRange }) {
  const bars = Array.from({ length: v.bars }, (_, i) => <span key={i}>{i + 1}</span>);
  // Only with Loop on: then it is a control, and tall enough to be one.
  if (!onRange || !v.looping)
    return (
      <div className="sb-ruler" aria-hidden="true">
        {bars}
      </div>
    );
  const [a, b] = v.range ?? [1, 4];
  const barAt = (box, x) =>
    Math.max(1, Math.min(v.bars, Math.floor(((x - box.left) / box.width) * v.bars) + 1));
  const down = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const from = barAt(box, event.clientX);
    const move = (e) => {
      const to = barAt(box, e.clientX);
      onRange(Math.min(from, to), Math.max(from, to));
    };
    const done = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', done);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', done);
    move(event);
  };
  const keys = (event) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    if (event.shiftKey) onRange(Math.max(1, Math.min(b, a + by)), b);
    else onRange(a, Math.max(a, Math.min(v.bars, b + by)));
  };
  return (
    <div
      className="sb-ruler"
      role="group"
      tabIndex={0}
      aria-label={fill(W.barsRange, a, b)}
      style={{ touchAction: 'none', cursor: 'ew-resize', minHeight: 28 }}
      onPointerDown={down}
      onKeyDown={keys}
    >
      {bars}
    </div>
  );
}

function Tracks({ v, on, children }) {
  const at = (bar) => `${((bar - 1) / v.bars) * 100}%`;
  const span = (from, to) => `${((to - from) / v.bars) * 100}%`;
  return (
    <section className="sb-tracks" aria-label={W.tracks}>
      <div className="sb-lanes">
        <Ruler v={v} onRange={on.range} />
        <ul className="sb-tracklist">
          {v.tracks.map((track) => {
            const isChosen = track.id === v.chosenId;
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
                    disabled={!on.choose}
                    onClick={() => on.choose(track.id)}
                  >
                    <span className="sb-chip" aria-hidden="true" />
                    <span className="sb-track-words">
                      <Data>{track.name}</Data>
                      <small>{track.kind}</small>
                    </span>
                  </button>
                  <Switch
                    on={track.mute}
                    className="sb-small sb-mute"
                    spoken={fill(W.muteOf, track.name)}
                    onChange={track.fixed ? undefined : on.mute && ((is) => on.mute(track.id, is))}
                  >
                    {W.mute}
                  </Switch>
                  <Switch
                    on={track.solo}
                    className="sb-small sb-solo"
                    spoken={fill(W.soloOf, track.name)}
                    onChange={track.fixed ? undefined : on.solo && ((is) => on.solo(track.id, is))}
                  >
                    {W.solo}
                  </Switch>
                </div>
                <div className="sb-lane">
                  {track.blocks.map((block, i) => (
                    <div
                      key={i}
                      role="img"
                      aria-label={fill(
                        W.takeOnTrack,
                        track.name,
                        Math.floor(block.from),
                        Math.ceil(block.to) - 1
                      )}
                      className={cx('sb-block', block.missing && 'is-missing')}
                      style={{ left: at(block.from), width: span(block.from, block.to) }}
                    >
                      {block.missing ? (
                        <span className="sb-block-word">{W.missingBlock}</span>
                      ) : (
                        <Wave heights={block.wave} />
                      )}
                    </div>
                  ))}
                  {isChosen && v.recordingTo && (
                    <div
                      className="sb-block is-recording"
                      style={{
                        left: at(v.recordingTo[0]),
                        width: span(v.recordingTo[0], v.recordingTo[1]),
                      }}
                    >
                      <Wave heights={v.recordingWave} />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="sb-lanes-over" aria-hidden="true">
          {v.range && (
            <span
              className="sb-range"
              style={{ left: at(v.range[0]), width: span(v.range[0], v.range[1] + 1) }}
            />
          )}
          {v.playhead && <span className="sb-playhead" style={{ left: at(v.playhead) }} />}
        </div>
      </div>
      {v.panel !== 'loading' && (
        <div className="sb-track-add">
          <Button
            spoken={W.addTrackSpoken}
            onClick={on.addTrack && ((e) => on.addTrack(e.currentTarget))}
          >
            {W.addTrack}
          </Button>
          <Button onClick={on.addMusic}>{W.addMusic}</Button>
          {v.showOne && <Button onClick={on.makeBeat}>{W.makeBeat}</Button>}
          {v.showOne && <p>{W.singOver}</p>}
        </div>
      )}
      {children}
    </section>
  );
}

function ListeningCard({ v, on }) {
  const kind = v.listening;
  const input = v.line ? fill(W.input, v.micName) : fill(W.microphone, v.micName);
  return (
    <div
      className={cx(
        'sb-card sb-listencard',
        (kind === 'bluetooth' || kind === 'late') && 'is-warn'
      )}
    >
      <Choice className="sb-device" onOpen={on.chooseInput}>
        {input}
      </Choice>
      <Choice className="sb-device" onOpen={on.chooseOutput}>
        {fill(W.listeningOn, v.outName)}
      </Choice>
      {kind === 'speakers' && <p className="sb-warn">{W.speakersWarning}</p>}
      {kind === 'speakers' && v.shiftMs == null && <p>{W.notMeasuredYet}</p>}
      {(kind === 'quick' || kind === 'speakers') && v.shiftMs != null && (
        <p>{fill(W.takesMoved, v.shiftMs)}</p>
      )}
      {kind === 'quick' && v.shiftMs == null && <p>{W.notMeasuredYet}</p>}
      {kind === 'late' && <p className="sb-warn sb-strong">{fill(W.lateTitle, v.shiftMs)}</p>}
      {kind === 'late' && <p>{W.lateHow}</p>}
      {kind === 'bluetooth' && <p className="sb-warn sb-strong">{W.bluetoothTitle}</p>}
      {kind === 'bluetooth' && <p>{W.bluetoothHow}</p>}
      <div className="sb-row">
        {kind === 'bluetooth' && (
          <Button tone="ink" onClick={on.useSpeakers}>
            {W.useSpeakers}
          </Button>
        )}
        <Button onClick={on.timing}>{W.timingCheck}</Button>
      </div>
    </div>
  );
}

function HearCard({ v, on }) {
  const level = (label, value, change) =>
    change ? (
      <Fader
        label={label}
        spoken={fill(W.levelOf, label)}
        value={value}
        min={0}
        max={100}
        text={fill(W.percent, value)}
        onChange={change}
      />
    ) : null;
  return (
    <div className="sb-card sb-hearcard" role="group" aria-label={W.whatIHear}>
      <p className="sb-strong">{W.whatIHear}</p>
      {v.hear && level(W.hearMe, v.meLevel, on.meLevel)}
      {level(W.hearMusic, v.musicLevel, on.musicLevel)}
      {level(W.click, v.clickLevel, on.clickLevel)}
      <div className="sb-row">
        {v.hear && (
          <Switch on={v.reverb} onChange={on.reverb}>
            {W.hearReverb}
          </Switch>
        )}
        <Switch on={v.countInOnly} onChange={on.countInOnly}>
          {W.countInOnly}
        </Switch>
      </div>
      {v.hear && v.hearMs > 0 && <p>{fill(W.msLate, v.hearMs)}</p>}
      {!v.hear && <p>{W.hearMyselfHint}</p>}
    </div>
  );
}

function InputBlock({ v, over = false }) {
  const quiet = v.quiet && !over;
  return (
    <div className="sb-input">
      <div className="sb-input-wave" aria-hidden="true">
        <Wave heights={v.inputWave} />
      </div>
      <Meter
        className="sb-bigmeter"
        spoken={W.inputLevel}
        value={v.level}
        hold={v.hold}
        over={over}
      />
      <div className="sb-input-scale" aria-hidden="true">
        <span className={cx(quiet && 'is-true')}>{W.tooQuiet}</span>
        <span className={cx(!quiet && !over && !v.silent && 'is-true')}>{W.goodLevel}</span>
        <span className={cx(over && 'is-true')}>{W.tooLoud}</span>
      </div>
    </div>
  );
}

function PanelHead({ v, on, big, live }) {
  const track = v.track;
  const voice = track.voice;
  const dead = ['asking', 'blocked', 'noinput', 'loading'].includes(v.panel);
  const hasTakes = v.panel === 'aftertake';
  const fold = v.fold;
  return (
    <div className="sb-panel-head">
      <h2>
        <button
          type="button"
          className="sb-btn sb-btn-clear sb-trackmenu"
          aria-haspopup="menu"
          aria-label={fill(W.trackMenu, track.name)}
          disabled={!on.trackMenu}
          onClick={(e) => on.trackMenu(e.currentTarget)}
        >
          <Data>{track.name}</Data>
          <Caret />
        </button>
      </h2>
      {!big && (
        <Meter
          className="sb-inmeter"
          spoken={W.inputLevel}
          value={dead ? 0 : v.level}
          hold={dead ? 0 : v.hold}
        />
      )}
      <Switch className="sb-only-phone" spoken={fill(W.muteOf, track.name)}>
        {W.mute}
      </Switch>
      <Switch className="sb-only-phone" spoken={fill(W.soloOf, track.name)}>
        {W.solo}
      </Switch>
      <Switch on={v.hear} className="sb-hear" onChange={dead ? undefined : on.hear}>
        {W.hearMyself}
      </Switch>
      {live ? (
        <span className="sb-soundword">{fill(W.sound, track.sound)}</span>
      ) : (
        <Choice
          spoken={fill(W.soundSpoken, track.name, track.sound)}
          className="sb-soundbox"
          onOpen={dead ? undefined : on.sound}
        >
          {fill(W.sound, track.sound)}
        </Choice>
      )}
      {voice && (
        <Switch on={v.autoPitch} className="sb-ap" onChange={dead ? undefined : on.autoPitch}>
          {W.autoPitch}
        </Switch>
      )}
      {voice && big && !live && v.apLine && <span className="sb-ap-line">{v.apLine}</span>}
      <span className="sb-spacer" />
      {hasTakes && <Button onClick={on.showTakes}>{W.takes}</Button>}
      {(fold === 'takes' || hasTakes) && (
        <Button className="sb-shed" onClick={on.notes}>
          {W.notes}
        </Button>
      )}
      {fold === 'takes' && <Button onClick={on.hideTakes}>{W.hideTakes}</Button>}
      {fold === 'tuner' && <Button onClick={on.hideTuner}>{W.hideTuner}</Button>}
      {!voice && fold !== 'tuner' && <Button onClick={on.tuner}>{W.tuner}</Button>}
    </div>
  );
}

const Hint = ({ title, children }) => (
  <div className="sb-hint">
    <p className="sb-hint-title">{title}</p>
    {children}
  </div>
);

/** An edge dragged over the parts moves to the nearest bar; the arrows move it one. */
function edgeDrag(event, edges, onEdge, k) {
  const row = event.currentTarget.parentElement.getBoundingClientRect();
  const whole = edges.at(-1) - edges[0];
  const move = (e) => {
    const bar = Math.round(edges[0] + ((e.clientX - row.left) / row.width) * whole);
    onEdge(k, bar);
  };
  const done = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', done);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', done);
}

function TakesFold({ v, on }) {
  const { edges, rows, pick, chosenPart, earlier } = v.takes;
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
        <div className="sb-takes-rows" data-scroll="y">
          {earlier > 0 && (
            <Button className="sb-earlier" onClick={on.earlier}>
              {fill(W.earlierTakes, earlier)}
            </Button>
          )}
          {rows.map((row) => (
            <div key={row.n} className="sb-take">
              {row.renaming != null ? (
                <input
                  type="text"
                  className="sb-take-field"
                  aria-label={fill(W.takeName, row.n)}
                  defaultValue={row.renaming}
                  data-made-up=""
                  maxLength={40}
                  autoFocus={row.focus}
                  onBlur={(e) => on.renamed?.(row.n, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.target.blur();
                    if (e.key === 'Escape') on.renamed?.(row.n, row.renaming);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="sb-btn sb-btn-clear sb-take-name"
                  aria-label={fill(W.renameTake, row.n)}
                  disabled={!on.rename}
                  onClick={() => on.rename(row.n)}
                >
                  {row.name ? <Data>{row.name}</Data> : fill(W.takeN, row.n)}
                </button>
              )}
              <div className="sb-take-parts" style={cols}>
                {Array.from({ length: parts }, (_, i) =>
                  !row.waves[i] ? (
                    <span key={i} className="sb-part-none" aria-hidden="true" />
                  ) : (
                    <button
                      type="button"
                      key={i}
                      aria-pressed={pick[i] === row.n}
                      aria-label={fill(W.usePart, row.n, ...bars(i))}
                      className={cx('sb-part', pick[i] === row.n && 'is-picked')}
                      disabled={!on.pick}
                      onClick={() => on.pick(i, row.n)}
                    >
                      <Wave heights={row.waves[i]} />
                    </button>
                  )
                )}
              </div>
              <Button
                className="sb-take-btn"
                spoken={fill(W.hearTake, row.n, ...bars(chosenPart))}
                off={!row.waves[chosenPart]}
                onClick={on.hearTake && (() => on.hearTake(row.n))}
              >
                <Icon name="play" />
              </Button>
              <Button
                className="sb-take-btn"
                spoken={fill(W.deleteTake, row.n)}
                onClick={on.deleteTake && (() => on.deleteTake(row.n))}
              >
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
              const wave = rows.find((item) => item.n === n)?.waves[i] || v.takes.pickWaves?.[i];
              return (
                <div
                  key={i}
                  role="img"
                  aria-label={fill(W.pickPart, ...bars(i), n ?? 0)}
                  className={cx('sb-part is-result', i === chosenPart && 'is-chosen')}
                >
                  {wave && <Wave heights={wave} />}
                </div>
              );
            })}
            {edges.slice(1, -1).map((edge, i) => (
              <button
                type="button"
                key={i}
                role="slider"
                aria-label={fill(W.edgeOf, i + 1, i + 2)}
                aria-valuemin={edges[i] + 1}
                aria-valuemax={edges[i + 2] - 1}
                aria-valuenow={edge}
                aria-valuetext={fill(W.barN, edge)}
                className="sb-edge"
                style={{ left: `${((edge - edges[0]) / whole) * 100}%`, touchAction: 'none' }}
                disabled={!on.edge}
                onPointerDown={(e) => edgeDrag(e, edges, on.edge, i + 1)}
                onKeyDown={(e) => {
                  const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
                  if (!by) return;
                  e.preventDefault();
                  on.edge(i + 1, edge + by);
                }}
              />
            ))}
          </div>
          <span className="sb-take-btn" aria-hidden="true" />
          <span className="sb-take-btn" aria-hidden="true" />
        </div>
      </div>
      <div className="sb-card sb-takes-side">
        <p className="sb-strong">{fill(W.barsRange, ...bars(chosenPart))}</p>
        <Button tone="ink" onClick={on.redoPart}>
          {W.redoPart}
        </Button>
        <p>{fill(W.redoPartHint, ...bars(chosenPart))}</p>
        <p className="sb-shed3">{W.tapPart}</p>
        <p className="sb-shed3">
          {W.dragEdge} {W.joinsSmoothed}
        </p>
        <span className="sb-spacer" />
        <div className="sb-startover">
          <Button onClick={on.startOver}>{W.startOver}</Button>
          <p>{W.startOverHow}</p>
        </div>
      </div>
    </div>
  );
}

function TunerFold({ v, on }) {
  const { note, needle, words, string } = v.tuner;
  const names = ['E', 'A', 'D', 'G', 'B', 'E'];
  return (
    <div className="sb-tunerfold">
      <div className="sb-tuner" role="img" aria-label={fill(W.tunerNeedle, note, words)}>
        <Data className="sb-tuner-note">{note}</Data>
        <div className="sb-tuner-scale" aria-hidden="true">
          <span className="sb-tuner-mid" />
          {needle != null && <span className="sb-tuner-needle" style={{ left: `${needle}%` }} />}
        </div>
        <p className="sb-strong">{words}</p>
      </div>
      <div className="sb-card sb-tuner-side">
        <Choice className="sb-device" onOpen={on.tuning}>
          {fill(W.tuning, W.tuningStandard)}
        </Choice>
        <div className="sb-strings" role="group" aria-label={W.strings}>
          {names.map((name, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={i === string}
              aria-label={fill(W.tunerString, 6 - i)}
              className={cx('sb-btn sb-btn-plain sb-string', i === string && 'is-chosen')}
              disabled={!on.string}
              onClick={() => on.string(i)}
            >
              <Data>{name}</Data>
            </button>
          ))}
        </div>
        <Choice className="sb-device" onOpen={on.chooseInput}>
          {fill(W.input, v.micName)}
        </Choice>
        <div className="sb-ampbox" role="group" aria-label={fill(W.chainOf, v.track.name)}>
          <Switch on={v.amp ? v.amp.on : true} className="sb-fx" onChange={on.amp?.on}>
            {W.amp}
          </Switch>
          {[
            [W.gain, v.amp?.gain, on.amp?.gain],
            [W.bright, v.amp?.bright, on.amp?.bright],
          ].map(([label, value, change]) =>
            change ? (
              <Fader
                key={label}
                label={label}
                value={value}
                min={0}
                max={100}
                text={fill(W.percent, value)}
                onChange={change}
              />
            ) : null
          )}
          <Switch on={v.amp ? v.amp.echo : false} className="sb-fx" onChange={on.amp?.echo}>
            {W.echo}
          </Switch>
          <Switch on={v.amp ? v.amp.reverb : true} className="sb-fx" onChange={on.amp?.reverb}>
            {W.reverb}
          </Switch>
        </div>
        {v.shiftMs != null && <p className="sb-shed3">{fill(W.takesMoved, v.shiftMs)}</p>}
      </div>
    </div>
  );
}

export function RecordView({ v, on }) {
  const live = ['counting', 'recording', 'tooloud'].includes(v.panel);
  const big = v.panel === 'empty' || v.panel === 'aftertake' || live;
  const track = v.track;
  return (
    <div
      className={cx(
        'sb-record-place',
        `is-${v.panel === 'aftertake' ? 'aftertake' : v.panel}`,
        v.fold && `is-fold-${v.fold}`,
        live && 'is-live',
        v.showOne ? 'is-one' : 'is-all'
      )}
    >
      <Tracks v={v} on={on}>
        {v.panel === 'loading' && (
          <div className="sb-opening" role="status">
            <p>{fill(W.openingProject, v.opening.name, v.opening.done, v.opening.of)}</p>
            <div className="sb-progress" aria-hidden="true">
              <span style={{ width: `${(v.opening.done / v.opening.of) * 100}%` }} />
            </div>
            <Button onClick={on.cancelOpening}>{W.cancel}</Button>
          </div>
        )}
      </Tracks>
      {v.panel !== 'loading' && (
        <section
          className={cx('sb-panel', `stem-${track.stem}`)}
          aria-label={fill(W.trackNamed, track.name, track.kind)}
          data-scroll="y"
        >
          <PanelHead v={v} on={on} big={big} live={live} />
          {(v.panel === 'empty' || v.panel === 'aftertake') && (
            <div className="sb-panel-body sb-three">
              <div className="sb-inputcol">
                {v.panel === 'aftertake' ? (
                  <Hint title={fill(W.takeIn, v.takeNumber)}>
                    <p>{W.afterTakeHow}</p>
                    {v.keyFound && <p className="sb-strong">{fill(W.keyFound, v.keyFound)}</p>}
                  </Hint>
                ) : (
                  <Hint title={track.voice ? W.pressRecord : W.pressRecordGuitar}>
                    {track.voice && v.apLine && <p className="sb-ap-under">{v.apLine}</p>}
                  </Hint>
                )}
                <InputBlock v={v} />
              </div>
              <HearCard v={v} on={on} />
              <ListeningCard v={v} on={on} />
            </div>
          )}
          {v.panel === 'asking' && (
            <div className="sb-panel-body">
              <Hint title={W.micAllow} />
            </div>
          )}
          {v.panel === 'blocked' && (
            <div className="sb-panel-body">
              <Hint title={W.micBlocked}>
                <p>
                  <span className="sb-for-mouse">{W.micBlockedHow}</span>
                  <span className="sb-for-touch">{W.micBlockedHowTouch}</span>
                </p>
                <Button tone="ink" onClick={on.tryAgain}>
                  {W.tryAgain}
                </Button>
              </Hint>
            </div>
          )}
          {v.panel === 'noinput' && (
            <div className="sb-panel-body">
              <Hint title={W.noMic}>
                <p>{W.noMicHow}</p>
                <div className="sb-row">
                  <Button tone="ink" onClick={on.tryAgain}>
                    {W.tryAgain}
                  </Button>
                  <Button onClick={on.chooseMic}>{W.chooseMic}</Button>
                </div>
              </Hint>
            </div>
          )}
          {v.panel === 'counting' && (
            <div
              className="sb-panel-body sb-count"
              role="status"
              aria-label={fill(W.countSpoken, v.count.beat, v.count.of)}
            >
              <strong aria-hidden="true">{v.count.beat}</strong>
              <div className="sb-count-dots" aria-hidden="true">
                {Array.from({ length: v.count.of }, (_, i) => (
                  <span
                    key={i}
                    className={
                      i + 1 < v.count.beat
                        ? 'is-done'
                        : i + 1 === v.count.beat
                          ? 'is-now'
                          : undefined
                    }
                  />
                ))}
              </div>
              <p>{W.getReady}</p>
            </div>
          )}
          {(v.panel === 'recording' || v.panel === 'tooloud') && (
            <div className="sb-panel-body sb-live">
              <p className="sb-hint-title">
                {v.panel === 'tooloud' ? W.tooLoudHow : fill(W.recordingTake, v.takeNumber)}
              </p>
              <div className="sb-livewave" aria-hidden="true">
                <Wave heights={v.liveWave} />
                <span className="sb-liveline" style={{ left: `${v.liveAt}%` }} />
              </div>
              <InputBlock v={v} over={v.panel === 'tooloud'} />
              <p className="sb-live-hint">{W.singNow}</p>
            </div>
          )}
          {v.fold === 'takes' && <TakesFold v={v} on={on} />}
          {v.fold === 'tuner' && <TunerFold v={v} on={on} />}
          <i className="sb-moresign" aria-hidden="true" />
        </section>
      )}
    </div>
  );
}
