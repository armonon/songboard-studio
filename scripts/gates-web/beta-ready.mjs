// May this build of the online beta go online? Lists what stands in the way; exits 1 if anything
// does. It changes and publishes nothing. Build first: STUDIO_BETA=1 npm run build:studio
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import process from 'node:process';
import { LICENCE_CONFIRMED, SOURCE_URL } from '../../src/studio-next/app/source.js';

const dist = '.local-data/studio-beta';
const blocks = [];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (!existsSync(`${dist}/index.html`)) {
  console.log('NOT READY: there is no beta build.');
  process.exit(1);
}
const version = git('rev-parse', '--short=10', 'HEAD');
const scripts = readdirSync(`${dist}/assets`)
  .filter((file) => file.endsWith('.js'))
  .map((file) => readFileSync(`${dist}/assets/${file}`, 'utf8'));
if (git('status', '--porcelain')) blocks.push('There are changes that are not committed.');
if (
  !scripts.some((text) => text.includes(version)) ||
  scripts.some((text) => text.includes(`${version}-changed`))
)
  blocks.push(`The build is not of this commit (${version}). Build it again.`);
if (!LICENCE_CONFIRMED)
  blocks.push('Owner: confirm the licence, AGPLv3 (LICENCE_CONFIRMED in source.js).');
if (!/^https:\/\//.test(SOURCE_URL))
  blocks.push('The source address is not set (SOURCE_URL in source.js).');
else if (!scripts.some((text) => text.includes(SOURCE_URL)))
  blocks.push('The build does not hold the source address. Build it again.');
else {
  // The public source must be the version people will use. Signed out, so a private one fails.
  const answer = await fetch(`${SOURCE_URL}/raw/main/VERSION`).catch(() => null);
  const there = answer?.ok ? (await answer.text()).trim() : '';
  if (there !== version)
    blocks.push(
      `${SOURCE_URL} ${there ? `holds version ${there}, not ${version}` : 'is not public yet, or holds no version'}.`
    );
}
if (scripts.some((text) => text.includes('LiveSet')))
  blocks.push("The Ableton export's template is in the build.");
for (const file of ['_headers', '_redirects', '404.html', 'sw.js', 'LICENSE.txt', 'NOTICE.txt'])
  if (!existsSync(`${dist}/${file}`)) blocks.push(`${file} is missing from the build.`);
if (!readFileSync(`${dist}/_headers`, 'utf8').includes('noindex'))
  blocks.push('The build does not keep search engines out.');
if (readdirSync(`${dist}/assets`).some((file) => file.startsWith('ort-wasm')))
  blocks.push('Song splitting is in the build.');
console.log(blocks.length ? `NOT READY:\n- ${blocks.join('\n- ')}` : `READY: ${version}`);
process.exitCode = blocks.length ? 1 : 0;
