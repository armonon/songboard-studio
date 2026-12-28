// Chop a sample: a page of Make. Cut a stretch of audio into pieces, hear them on pads, and
// make them a second beat. One numbering: pad 3 plays the piece marked 3.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Choice, Icon, Tabs, cx, drag } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';
import { PAD_ORDER } from './project.js';
import { piecesOf, shapeOf } from './chop.js';

function Wave({ heights }) {
  return (
    <svg
      className="sb-wave"
      viewBox={`0 0 ${heights.length * 3} 24`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {heights.map((h, i) => (
        <rect key={i} x={i * 3} y={12 - h * 11} width="2" height={Math.max(1, h * 22)} />
      ))}
    </svg>
  );
}

export function ChopPage({ sample, chop, starts, range, tempo, recording, lit, actions }) {
  const frames = sample ? sample.channels[0].length : 0;
  const [from, to] = range;
  const chosen = Math.min(chop.chosen, Math.max(0, starts.length - 1));
  const pieces = piecesOf(starts, to);
  const piece = pieces[chosen];
  const whole = useMemo(
    () => (sample ? shapeOf(sample.channels, 0, frames, 200) : []),
    [sample, frames]
  );
  const used = useMemo(
    () => (sample && to > from ? shapeOf(sample.channels, from, to, 160) : []),
    [sample, from, to]
  );
  const close = useMemo(
    () => (sample && piece ? shapeOf(sample.channels, piece.start, piece.end, 72) : []),
    [sample, piece?.start, piece?.end] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const wave = useRef(null);
  const file = useRef(null);
  const [, setSize] = useState(0);
  useEffect(() => {
    const size = () => setSize(innerWidth);
    addEventListener('resize', size);
    return () => removeEventListener('resize', size);
  }, []);

  const percent = (frame) => (frames ? (frame / frames) * 100 : 0);
  const frameAt = (clientX) => {
    const box = wave.current.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (clientX - box.left) / box.width)) * frames);
  };
  const bar = (frame) => Math.floor(frame / ((sample.rate * 240) / tempo) + 1e-6) + 1;
  const inUsed = (frame) => (to > from ? ((frame - from) / (to - from)) * 100 : 0);

  const handle = (end) => ({
    onPointerDown: (e) => drag(e, (m) => actions.stretch(end, frameAt(m.clientX))),
    onKeyDown: (e) => {
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (!by) return;
      e.preventDefault();
      actions.stretch(end, (end ? to : from) + by * Math.round(sample.rate / 20));
    },
  });

  return (
    <div className="sb-page sb-chop">
      <div className="sb-pagehead">
        <Button tone="clear" className="sb-back" onClick={actions.back}>
          <Icon name="back" />
          <span>{fill(W.backTo, W.placeMake)}</span>
        </Button>
        <div className="sb-pagehead-words">
          <h1>{W.chop}</h1>
          <p>{W.chopLine}</p>
        </div>
      </div>
      <div className="sb-chop-source">
        <Choice onOpen={() => file.current.click()}>
          {fill(W.chopFrom, sample ? sample.name : W.none)}
        </Choice>
        <Button className="sb-tool-extra" onClick={() => file.current.click()}>
          {W.chooseFile}
        </Button>
        <Button className="sb-tool-extra" onClick={actions.record}>
          {recording ? W.stopRecording : W.recordSample}
        </Button>
        <input
          ref={file}
          type="file"
          accept="audio/*"
          hidden
          data-testid="chop-file"
          onChange={(e) => {
            if (e.target.files[0]) actions.file(e.target.files[0]);
            e.target.value = '';
          }}
        />
        <span className="sb-spacer" />
        <span className="sb-chop-by">{W.chopBy}</span>
        <Tabs
          spoken={W.chopBy}
          items={[
            { key: 'hits', label: W.chopHits },
            { key: 'beats', label: W.chopBeats },
            { key: 'even', label: W.chopEven },
          ]}
          chosen={chop.by}
          onChoose={actions.by}
        />
        <Choice off={!sample} onOpen={actions.piecesMenu}>
          {fill(W.pieces, chop.pieces)}
        </Choice>
      </div>
      <div className="sb-chopwave stem-vox" ref={wave}>
        <div className="sb-chopwave-all" role="img" aria-label={fill(W.sampleWave, starts.length)}>
          {sample && <Wave heights={whole} />}
        </div>
        {sample && (
          <>
            <div
              className="sb-chopwave-used"
              style={{ left: `${percent(from)}%`, right: `${100 - percent(to)}%` }}
            >
              <span aria-hidden="true">
                <Wave heights={used} />
              </span>
              {starts.map((start, i) => (
                <span
                  key={i}
                  className="sb-cut"
                  style={{ left: `${inUsed(start)}%`, touchAction: 'none' }}
                  onPointerDown={(e) =>
                    i > 0 && drag(e, (m) => actions.moveCut(i, frameAt(m.clientX)))
                  }
                >
                  <b>{i + 1}</b>
                </span>
              ))}
            </div>
            {[
              [0, from, W.sampleStart, 'is-start'],
              [1, to, W.sampleEnd, 'is-end'],
            ].map(([end, at, label, className]) => (
              <button
                type="button"
                key={label}
                role="slider"
                aria-label={label}
                aria-valuemin={1}
                aria-valuemax={bar(frames - 1)}
                aria-valuenow={bar(end ? at - 1 : at)}
                aria-valuetext={fill(W.barN, bar(end ? at - 1 : at))}
                className={cx('sb-stretch', className)}
                style={{ left: `${percent(at)}%`, touchAction: 'none' }}
                {...handle(end)}
              />
            ))}
          </>
        )}
      </div>
      <div className="sb-chop-pads">
        <div className="sb-pads is-sliced stem-vox" role="group" aria-label={W.pads}>
          {PAD_ORDER.map((i) => (
            <button
              type="button"
              key={i}
              aria-pressed={i === chosen && Boolean(sample)}
              aria-label={fill(W.sliceOf, i + 1)}
              disabled={i >= starts.length}
              className={cx('sb-pad', i === chosen && sample && 'is-chosen', lit === i && 'is-hit')}
              onPointerDown={(e) => e.button === 0 && actions.pad(i)}
              onClick={(e) => e.detail === 0 && actions.pad(i)}
            >
              <span className="sb-pad-name">{fill(W.slice, i + 1)}</span>
            </button>
          ))}
        </div>
        <div className="sb-chop-piece">
          {sample && piece ? (
            <>
              <p className="sb-strong">
                {fill(W.barsRange, bar(from), bar(to - 1))}. {fill(W.sliceOf, chosen + 1)}
              </p>
              <div className="sb-piecewave stem-vox" aria-hidden="true">
                <Wave heights={close} />
              </div>
              <p className="sb-chop-hint">{W.chopHint}</p>
              <p className="sb-chop-hint">{W.chopStretchHint}</p>
            </>
          ) : (
            <p className="sb-chop-hint">{W.dropHere}</p>
          )}
        </div>
      </div>
    </div>
  );
}
