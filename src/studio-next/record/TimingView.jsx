// The Timing check page as the approved pictures draw it (mock/Pages.jsx).
import { Button, Choice, Icon, cx } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';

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

/** state: ready, headphones, listening, quick, late, bluetooth. `failed`: the last try did not work. */
export const timingBar = (state, progress, on) => {
  const next = (word, go, plain) => (
    <Button tone={plain ? 'bar' : 'next'} className="sb-next" onClick={go}>
      {word}
    </Button>
  );
  return {
    transport: 'none',
    status:
      { listening: W.listening, ready: W.notMeasuredYet, headphones: W.notMeasuredYet }[state] ||
      (state === 'bluetooth' ? W.bluetoothTitle : W.measuredHere),
    progress: state === 'listening' ? progress : undefined,
    next: {
      ready: next(W.startCheck, on.start),
      headphones: next(W.startCheck, on.start),
      listening: next(W.cancel, on.cancel, true),
      bluetooth: (
        <>
          {next(W.checkAgain, on.start, true)}
          {next(W.useSpeakers, on.useSpeakers)}
        </>
      ),
    }[state] || (
      <>
        {next(W.checkAgain, on.start, true)}
        {next(W.done, on.done)}
      </>
    ),
  };
};

export function TimingView({ state, ms, failed, micName, outName, on }) {
  const wired = state === 'quick' || state === 'headphones';
  const result = state === 'quick' || state === 'late' ? ms : null;
  const waiting = state === 'ready' || state === 'headphones' || state === 'listening';
  return (
    <div className={cx('sb-page sb-timing', `is-${state}`)}>
      <div className="sb-pagehead">
        <Button tone="clear" className="sb-back" onClick={on.done}>
          <Icon name="back" />
          <span>{fill(W.backTo, W.placeRecord)}</span>
        </Button>
        <div className="sb-pagehead-words">
          <h1>{W.timingCheck}</h1>
          <p>{W.timingLine}</p>
        </div>
      </div>
      <div className="sb-timing-cols" data-scroll="y">
        <section className="sb-timing-main" aria-label={W.timingCheck}>
          {waiting && (
            <>
              {failed && (
                <p className="sb-verdict" role="alert">
                  {W.scaleWrongHow}
                </p>
              )}
              <ol className="sb-bigsteps">
                <li>{wired ? W.timingStepCup : W.timingStepSpeakers}</li>
                <li>{W.timingStepQuiet}</li>
                {wired && <li>{W.timingStepBack}</li>}
              </ol>
              <p>{state === 'listening' ? W.listening : W.timingFollows}</p>
              <PlayedHeard />
            </>
          )}
          {result != null && (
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
          <Choice className="sb-device" onOpen={on.chooseInput}>
            {fill(W.microphone, micName)}
          </Choice>
          <Choice className="sb-device" onOpen={on.chooseOutput}>
            {fill(W.listeningOn, outName)}
          </Choice>
          {result != null && <p>{fill(W.keptFor, micName, outName)}</p>}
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
          {result != null && (
            <label className="sb-field sb-shed3">
              <span>{W.setByHand}</span>
              <input
                type="text"
                inputMode="numeric"
                key={result}
                defaultValue={result}
                data-made-up=""
                onBlur={(e) => on.byHand?.(Number(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
              />
            </label>
          )}
        </aside>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}
