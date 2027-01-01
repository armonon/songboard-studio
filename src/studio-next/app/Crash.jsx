// Shown in place of a screen that failed. React Router's own message is for developers.
import { useEffect } from 'react';
import { useRouteError } from 'react-router-dom';
import { HOME } from './routes.js';

export default function Crash() {
  const error = useRouteError();
  useEffect(() => console.error(error), [error]);
  const text = String(error?.message || error || 'Unknown error');
  // After an update the page may ask for a file that is gone; a reload gets the new ones.
  const old = /dynamically imported module|module script|preload CSS/i.test(text);
  return (
    <section className="studio-app-crash" role="alert">
      <h1>{old ? 'This page needs a reload' : 'Something went wrong'}</h1>
      <p>
        {old
          ? 'Songboard was updated, or the connection dropped.'
          : 'This screen stopped working. Reload to try again.'}{' '}
        Work already saved on this device is still there.
      </p>
      <p>
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>{' '}
        <a href={HOME}>Go to the start</a>
      </p>
      <details>
        <summary>Details for a bug report</summary>
        <pre>
          {text}
          {import.meta.env.VITE_STUDIO_VERSION &&
            '\nVersion ' + import.meta.env.VITE_STUDIO_VERSION}
        </pre>
      </details>
    </section>
  );
}
