// Before the beta opens: says so when this browser cannot run the studio, or has not been tried.
import { useState } from 'react';
import { fit } from './fit.js';

const SEEN = 'songboard-beta-anyway';
const seen = () => {
  try {
    return sessionStorage.getItem(SEEN) === '1';
  } catch {
    return false;
  }
};

export default function Gate({ children, found = fit() }) {
  const [anyway, setAnyway] = useState(seen);
  const cannot = found.missing.length > 0;
  if (!cannot && ((found.chrome && found.wide) || anyway)) return children;
  const open = () => {
    try {
      sessionStorage.setItem(SEEN, '1');
    } catch {
      /* asked again after a reload */
    }
    setAnyway(true);
  };
  return (
    <main className="studio-beta-gate">
      <h1>Songboard beta</h1>
      {cannot ? (
        <p>
          This browser cannot run the studio. It lacks: {found.missing.join(', ')}. Open this page
          in Chrome on a computer.
        </p>
      ) : (
        <>
          <p>
            {found.chrome
              ? 'The studio needs a wider window. There is no phone or tablet layout yet.'
              : 'So far the studio has only been tried in Chrome on a computer. In this browser, parts of it may not work.'}
          </p>
          <button type="button" onClick={open}>
            Open it anyway
          </button>
        </>
      )}
      <p>
        <a href="/about" target="_blank" rel="noopener">
          About and source code
        </a>
      </p>
    </main>
  );
}
