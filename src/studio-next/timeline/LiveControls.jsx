import { useState } from 'react';
import * as edit from './model.js';

export function LiveControls({ project, clip, apply }) {
  const [point, select] = useState(0);
  const { live, id } = clip;
  const ids = new Set([id]);
  const set = (fields) => apply(edit.setLiveBlock(project, id, fields));
  const at = Math.min(point, live.points.length - 1);
  const p = live.points[at];
  const change = (fields) =>
    set({ points: live.points.map((v, i) => (i === at ? { ...v, ...fields } : v)) });
  const number = (label, value, low, high, step, commit) => (
    <label>
      {label}
      <input
        type="number"
        min={low}
        max={high}
        step={step}
        value={Number(value.toFixed(4))}
        onChange={(e) => {
          const x = e.target.valueAsNumber;
          if (Number.isFinite(x) && x >= low && x <= high) commit(x);
        }}
      />
    </label>
  );
  return (
    <div className="sbt-live-controls">
      {number('Start (beats)', clip.start, 0, 100000, 0.25, (v) =>
        apply(edit.moveBlocks(project, ids, v - clip.start))
      )}
      {number('Level (dB)', clip.gain, -60, 12, 1, (v) =>
        apply(edit.addGain(project, ids, v - clip.gain))
      )}
      {number('Semitones', live.pitch, -12, 12, 1, (v) => set({ pitch: v }))}
      <button
        className="sb-btn sb-btn-plain"
        disabled={clip.length <= 2 * edit.MIN_BEATS}
        onClick={() => apply(edit.splitBlocks(project, ids, clip.start + clip.length / 2))}
      >
        Cut in half
      </button>
      <label>
        Move
        <select value={at} onChange={(e) => select(+e.target.value)}>
          {live.points.map((v, i) => (
            <option value={i} key={i}>
              {(v.at / 48000).toFixed(2)} s
            </option>
          ))}
        </select>
      </label>
      {p && number('Gain (%)', p.gain * 100, 0, 200, 1, (v) => change({ gain: v / 100 }))}
      {p &&
        number('Glide (ms)', p.glide / 48, 0, 10000, 5, (v) =>
          change({ glide: Math.round(v * 48) })
        )}
      {p &&
        ['Low', 'Mid', 'High'].map((name, i) => {
          const tone = p.tone || [1, 1, 1];
          return (
            <span key={name}>
              {number(name + ' (dB)', 20 * Math.log10(tone[i]), -60, 6, 1, (v) =>
                change({
                  tone: tone.map((x, j) => (j === i ? 10 ** (v / 20) : x)),
                  cutoff: p.cutoff ?? 1,
                })
              )}
            </span>
          );
        })}
      {p &&
        number(
          'Highs cut (%)',
          p.cutoff == null || p.cutoff === 1
            ? 0
            : (100 * Math.log((-2 * Math.PI * 18000) / 48000 / Math.log1p(-p.cutoff))) /
                Math.log(80),
          0,
          100,
          1,
          (v) =>
            change({
              tone: p.tone || [1, 1, 1],
              cutoff: v === 0 ? 1 : 1 - Math.exp((-2 * Math.PI * 18000 * 80 ** (-v / 100)) / 48000),
            })
        )}
      {live.loop && (
        <button className="sb-btn sb-btn-plain" onClick={() => set({ loop: null })}>
          Remove loop
        </button>
      )}
    </div>
  );
}
