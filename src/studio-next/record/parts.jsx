// The design lock's drawn parts that only Record uses (mock/ui.jsx): the meter and a
// waveform drawn from heights (0 to 1).
import { cx } from '../shell/ui.jsx';
import { W } from '../shell/words.js';

export function Meter({ spoken, value, hold, over = false, className }) {
  return (
    <div
      role="meter"
      aria-label={spoken}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={over ? W.tooLoud : undefined}
      className={cx('sb-meter', over && 'is-over', className)}
      style={{ '--part': value, '--hold': hold ?? value }}
    >
      <span className="sb-meter-fill" aria-hidden="true" />
      <span className="sb-meter-zone" aria-hidden="true" />
      <span className="sb-meter-hold" aria-hidden="true" />
    </div>
  );
}

export function Wave({ heights, className }) {
  return (
    <svg
      className={cx('sb-wave', className)}
      viewBox={`0 0 ${Math.max(1, heights.length) * 3} 24`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {heights.map((height, i) => (
        <rect key={i} x={i * 3} y={12 - height * 11} width="2" height={Math.max(1, height * 22)} />
      ))}
    </svg>
  );
}

/** `count` heights from any number of them, so a block's bars keep their drawn width. */
export function resample(heights, count) {
  if (!heights.length) return [];
  return Array.from({ length: count }, (_, i) => {
    const a = Math.floor((i * heights.length) / count);
    const b = Math.max(a + 1, Math.floor(((i + 1) * heights.length) / count));
    return Math.max(...heights.slice(a, b));
  });
}
