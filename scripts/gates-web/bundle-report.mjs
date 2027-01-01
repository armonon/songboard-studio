// What is in the studio build. Fails on: a source file outside the studio's allow list, an npm
// package missing from NOTICE.md, anything that looks like a key, or a server route of the shop.
// Build first (vite.config.studio.js). Writes .local-data/studio-meta/bundle-report.md.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// STUDIO_BETA=1: the online beta's build instead.
const beta = process.env.STUDIO_BETA === '1';
const dist = beta ? '.local-data/studio-beta' : '.local-data/studio-dist';
const meta = beta ? '.local-data/studio-beta-meta' : '.local-data/studio-meta';

const ALLOWED = [
  /^src\/studio\//,
  /^src\/studio-next\/(analysis|app|cloud|engine|export|fx|guitar|instruments|live|make|mix|mock|project|record|shell|timeline|voice)\//,
  /^src\/studio-dsp\//,
  /^src\/labs\/(audio|canvas|clean|keybpm|lyric|pocket|split|vox)\//,
  /^src\/labs\/(LabShell\.jsx|labsSeo\.js|files\.js|labs\.css)$/,
  /^src\/components\/(studio|stems)\//,
  /^src\/utils\//,
  /^src\/loop\/(autoKey|pitch|lessonMedia)\.js$/,
  /^src\/pages\/(SattariStudioPage\.jsx|stemSeparatorGoals\.js)$/,
  /^src\/pwa\/(StudioPwaUi\.jsx|studioPwa\.css)$/,
  /^src\/context\/ThemeContext\.tsx$/,
  /^src\/data\/(instrumentTunerPages\.js|musicReference\.js|sattariSuiteCatalog\.json)$/,
  /^src\/hooks\/(useStemSeparator|usePracticeMemory)\.js$/,
  /^src\/(fonts|styles|styles-[a-z-]+)\.css$/,
];
// Inside allowed folders, but the shop's: never in the studio.
const FORBIDDEN = [
  /^src\/utils\/(checkout|inventory|fulfillment|booking|studioBooking|seo|siteMeasurement|siteMetrics|monitoring|sentryClient|shop|product|cart|staff|admin|instagram)/i,
];
// Splitting songs into stems stays out of the online beta until the rights are cleared. The
// key detector uses the Fourier transform of demucs-web (its fft.js): that is not splitting.
const NOT_IN_BETA =
  /^src\/(utils\/stemSeparator(Client|Engine|Model|\.worker)|studio-next\/live\/split)|demucs-web\/src\/(index|processor)\.js/;
const SECRETS = {
  'Stripe key': /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/,
  'Stripe webhook secret': /\bwhsec_[A-Za-z0-9]{10,}/,
  'Resend key': /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/,
  'Google API key': /\bAIza[0-9A-Za-z_-]{35}\b/,
  'GitHub token': /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  'Netlify token': /\bnfp_[A-Za-z0-9]{30,}/,
  'AWS key': /\bAKIA[0-9A-Z]{16}\b/,
  'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  'JSON web token': /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
  'Sentry DSN': /https:\/\/[0-9a-f]{32}@[a-z0-9.]*sentry\.io/,
};
// Code of the shop that must not be there at all.
const SHOP_CODE = [
  '/api/create-checkout-session',
  '/api/checkout',
  '/api/inventory',
  '/api/admin',
  '/api/site-event',
  '/api/service-inquiry',
  '/api/studio-booking',
  'checkout.stripe.com',
  'js.stripe.com',
  'staff-cc6436694e',
  'service-inquiry',
  'data-netlify',
];

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
  );
const posix = (path) => path.split(sep).join('/');

const modules = JSON.parse(readFileSync(`${meta}/modules.json`, 'utf8'));
const sources = modules.filter((id) => id.startsWith('src/'));
const packages = new Set(
  modules
    .filter((id) => id.includes('node_modules/'))
    .map((id) => {
      const rest = id.slice(id.lastIndexOf('node_modules/') + 13).split('/');
      return rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    })
);
// The table's columns are padded with spaces.
const notice = readFileSync('src/studio-next/app/licence/NOTICE.md', 'utf8').replace(/ +/g, ' ');

const violations = [];
for (const id of sources) {
  const clean = id.split('?')[0];
  if (!ALLOWED.some((rule) => rule.test(clean)) || FORBIDDEN.some((rule) => rule.test(clean)))
    violations.push(`source file not allowed in the studio build: ${id}`);
}
if (beta)
  for (const id of modules)
    if (NOT_IN_BETA.test(id)) violations.push(`stem splitting in the online beta: ${id}`);
for (const name of packages)
  if (!notice.includes(`| ${name} |`)) violations.push(`package missing from NOTICE.md: ${name}`);

const files = walk(dist);
const text = files.filter((file) =>
  /\.(js|mjs|css|html|json|webmanifest|txt)$|_headers$/.test(file)
);
const shopLinks = new Map();
const hosts = new Set();
for (const file of text) {
  const body = readFileSync(file, 'utf8');
  const name = posix(relative(dist, file));
  for (const [what, rule] of Object.entries(SECRETS))
    if (rule.test(body)) violations.push(`${what} in ${name}`);
  if (name === 'NOTICE.txt' || name === 'LICENSE.txt') continue;
  for (const needle of SHOP_CODE)
    if (body.includes(needle)) violations.push(`shop code "${needle}" in ${name}`);
  for (const [, link] of body.matchAll(
    /["'`](\/(?:shop|services|guides|tools|keys|bpm|learn|hub|tuner|violin-strings|guitar-strings)[^"'`]*)["'`]/g
  ))
    shopLinks.set(link, name);
  for (const [, host] of body.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi))
    hosts.add(host);
}
const shopText = text.filter((file) => readFileSync(file, 'utf8').includes('Woodland Hills shop'));

const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
const open = [];
if (/SOURCE_URL = '';/.test(readFileSync('src/studio-next/app/source.js', 'utf8')))
  open.push('The source-offer link is still the placeholder (source.js).');
const unknown = notice.split('## Unknown: settle before publishing')[1]?.match(/^\d+\./gm)?.length;
if (unknown) open.push(`${unknown} items of unknown licence or origin (end of NOTICE.md).`);

const list = (items) => (items.length ? items.map((item) => `- ${item}`).join('\n') : 'None.');
const report = `# Studio bundle report

**${violations.length ? `FAIL: ${violations.length} violations` : 'No violations; exceptions below.'}**

${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB. ${sources.length} source files of ours, ${packages.size} npm packages. ${text.length} text files scanned for ${Object.keys(SECRETS).length} kinds of key and ${SHOP_CODE.length} shop code markers.

## Violations
${list(violations)}

## Exceptions: main-site content still in the bundle
Shop wording in: ${shopText.map((file) => posix(relative(dist, file))).join(', ') || 'none'}.

${shopLinks.size} links to main-site pages (in the studio they lead back to /studio):
${list([...shopLinks.keys()].sort())}

## Open before publishing
${list(open)}

## Host names that appear anywhere in the bundle (most are text or comments)
${list([...hosts].sort())}

## npm packages
${list([...packages].sort())}

## Source files
${list(sources)}
`;
writeFileSync(`${meta}/bundle-report.md`, report);
console.log(report.split('## npm packages')[0]);
process.exitCode = violations.length ? 1 : 0;
