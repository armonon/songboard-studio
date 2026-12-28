import { Link } from 'react-router-dom';
import { HOME } from './routes.js';
import { LICENCE_CONFIRMED, SOURCE_URL } from './source.js';

// Not from an approved design picture: the design has no about box yet. It exists so the AGPL
// source offer has a place. See LICENSE-STUDIO-PROPOSAL.md.
export default function About() {
  return (
    <section className="studio-app-about" aria-labelledby="about-title">
      <h1 id="about-title">About Songboard</h1>
      <p>
        {LICENCE_CONFIRMED
          ? 'Free software under the GNU Affero General Public License, version 3. It comes with no warranty.'
          : 'Licence proposed: GNU Affero General Public License, version 3. Not yet confirmed by the owner.'}
      </p>
      <p>
        {SOURCE_URL ? (
          <a href={SOURCE_URL} rel="noopener noreferrer" target="_blank">
            Get the source code
          </a>
        ) : (
          'Source code link: not set yet.'
        )}
      </p>
      <ul>
        <li>
          <a href="/LICENSE.txt">Licence text</a>
        </li>
        <li>
          <a href="/NOTICE.txt">Third-party parts</a>
        </li>
      </ul>
      {import.meta.env.VITE_STUDIO_VERSION && <p>Version {import.meta.env.VITE_STUDIO_VERSION}</p>}
      <Link to={HOME}>Back to the studio</Link>
    </section>
  );
}
