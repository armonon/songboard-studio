// The three drawings of the first-run tiles, as the approved picture has them.
import { cx } from './ui.jsx';

// The mock's fixed stream, so the drawing is the picture's drawing.
function bars(seed, count, quiet = []) {
  let state = seed >>> 0 || 1;
  return Array.from({ length: count }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const value = 0.25 + (state / 4294967296) * 0.75;
    return quiet.some(([from, to]) => i / count >= from && i / count < to) ? 0.04 : value;
  });
}

function Wave({ seed, count, quiet }) {
  return (
    <svg
      className="sb-wave"
      viewBox={`0 0 ${count * 3} 24`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {bars(seed, count, quiet).map((height, i) => (
        <rect key={i} x={i * 3} y={12 - height * 11} width="2" height={Math.max(1, height * 22)} />
      ))}
    </svg>
  );
}

export function StartArt({ kind }) {
  if (kind === 'sing')
    return (
      <span className="sb-art sb-art-wave stem-vox" aria-hidden="true">
        <Wave seed={11} count={48} quiet={[[0.45, 0.52]]} />
      </span>
    );
  if (kind === 'beat')
    return (
      <span className="sb-art sb-art-pads stem-drm" aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className={cx([1, 6, 8, 12, 15].includes(i) && 'is-hit')} />
        ))}
      </span>
    );
  return (
    <span className="sb-art sb-art-songs" aria-hidden="true">
      {[0, 1].map((n) => (
        <span key={n} className="sb-art-song">
          {['vox', 'drm', 'bas', 'oth'].map((stem, i) => (
            <span key={stem} className={`stem-${stem}`}>
              <Wave seed={20 + n * 7 + i} count={26} />
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
