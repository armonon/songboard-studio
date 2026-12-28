// Writes the public source of the online beta: the files it is built from, the code of its
// .wasm files, and what is needed to build them, with no history and nothing of the shop.
// Commit and build first:  STUDIO_BETA=1 npm run build:studio
//   node scripts/gates-web/export-source.mjs          writes .local-data/studio-source/
//   node scripts/gates-web/export-source.mjs --prove  also builds that copy and compares
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { LICENCE_CONFIRMED } from '../../src/studio-next/app/source.js';

// What the beta replaces, not what the full studio does.
process.env.STUDIO_BETA = '1';
const { REPLACED } = await import('../../vite.config.studio.js');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const version = git('rev-parse', '--short=10', 'HEAD');
if (git('status', '--porcelain')) throw new Error('Commit first: the source must match a commit.');
const out = path.resolve('.local-data/studio-source', version);
if (existsSync(out)) throw new Error(`${out} is there already.`);

const built = JSON.parse(readFileSync('.local-data/studio-beta-meta/modules.json', 'utf8'));
const tracked = git('ls-files').split('\n');
const wanted = new Set([
  ...built.filter((id) => id.startsWith('src/')).map((id) => id.split('?')[0]),
  // All of the new studio and its engines: tests, tools and what is only named in a string.
  ...tracked.filter((file) => /^(src\/studio-next|wasm)\//.test(file)),
  // Test helpers and pictures are not needed to build; public files the build copies are.
  ...tracked.filter((file) =>
    /^public\/(fonts\/(inter|sora)\.woff2|images\/stemdeck\/)/.test(file)
  ),
  'public/audio-codec-credits.txt',
  'scripts/gates-web/bundle-report.mjs',
  'scripts/gates-web/export-source.mjs',
  'scripts/gates-web/beta-ready.mjs',
  'vite.config.studio.js',
  'package-lock.json',
]);
// Styles name fonts and other styles that the module list does not show.
const missing = [...wanted].filter((file) => !tracked.includes(file) && !built.includes(file));
if (missing.length) throw new Error(`Not in the repository: ${missing.join(', ')}`);
for (const file of [...wanted].sort()) {
  mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
  cpSync(file, path.join(out, file));
}

// Files of the main site that the build replaces: their names must exist, their contents stay here.
for (const [file, stub] of Object.entries(REPLACED)) {
  if (existsSync(path.join(out, file))) continue;
  mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
  writeFileSync(
    path.join(out, file),
    `// Not part of this source. The studio build uses src/studio-next/app/${stub} instead.\nexport {};\n`
  );
}

// The shop's package file names the shop's commands; the studio needs the packages only.
const { dependencies, devDependencies, engines, type } = JSON.parse(
  readFileSync('package.json', 'utf8')
);
const write = (file, text) => writeFileSync(path.join(out, file), text);
write(
  'package.json',
  `${JSON.stringify(
    {
      name: 'sattari-songboard-web',
      version: '0.0.0',
      private: true,
      type,
      license: 'AGPL-3.0-only',
      scripts: {
        build: 'STUDIO_BETA=1 vite build --config vite.config.studio.js',
        preview: 'STUDIO_BETA=1 vite preview --config vite.config.studio.js',
      },
      engines,
      dependencies,
      devDependencies,
    },
    null,
    2
  )}\n`
);
write('VERSION', `${version}\n`);
const state = LICENCE_CONFIRMED ? '' : 'PROPOSED licence, not yet confirmed by the owner.\n\n';
write('LICENSE', state + readFileSync('src/studio-next/app/licence/AGPL-3.0.txt', 'utf8'));
write(
  'README.md',
  `# Sattari Songboard, web studio

The source of version ${version}. ${LICENCE_CONFIRMED ? 'Licensed' : 'Proposed to be licensed'} under the GNU Affero General Public License,
version 3 (LICENSE). Parts by others keep their own licences: src/studio-next/app/licence/NOTICE.md.
The Sattari name and marks are not licensed with the code.

    npm install
    npm run build      # writes .local-data/studio-beta
    npm run preview    # http://127.0.0.1:4300

The export for Ableton Live is not in this source, so the two tests that use it fail here.

The .wasm files are in the source. To build them again you need Emscripten:
wasm/engine/build-wasm.sh, wasm/dsp/build-wasm.sh and wasm/dsp/test/fx_build_wasm.sh.
`
);

const walk = (dir, base = dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full, base) : [path.relative(base, full)];
  });
const files = walk(out);
const KEYS =
  /(AKIA[0-9A-Z]{16}|sk_live_\w+|sk-ant-[\w-]{20,}|gh[pousr]_\w{30,}|whsec_\w{20,}|nfp_\w{30,}|AIza[\w-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const PERSONAL = /(\/Users\/[a-z]+|[\w.]+@(gmail|icloud|me)\.com)/i;
const bad = { key: [], personal: [] };
for (const file of files) {
  const text = readFileSync(path.join(out, file), 'latin1');
  if (KEYS.test(text)) bad.key.push(file);
  // The amp code's vendored libraries carry their authors' addresses.
  if (!file.startsWith('wasm/dsp/vendor/nam/') && PERSONAL.test(text)) bad.personal.push(file);
}
console.log(`${files.length} files in ${out}`);
console.log(`files with a key: ${bad.key.length ? bad.key.join(', ') : 'none'}`);
console.log(
  `files naming a home folder or private address: ${bad.personal.length ? bad.personal.join(', ') : 'none'}`
);
if (bad.key.length) process.exitCode = 1;

if (process.argv.includes('--prove')) {
  symlinkSync(path.resolve('node_modules'), path.join(out, 'node_modules'));
  execFileSync(
    'node',
    ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.config.studio.js'],
    {
      cwd: out,
      env: { ...process.env, STUDIO_BETA: '1' },
      stdio: ['ignore', 'ignore', 'inherit'],
    }
  );
  const sums = (dir) =>
    walk(dir)
      .sort()
      .map((file) => {
        const sum = createHash('sha256')
          .update(readFileSync(path.join(dir, file)))
          .digest('hex');
        return `${sum} ${file}`;
      });
  const here = sums('.local-data/studio-beta');
  const there = new Set(sums(path.join(out, '.local-data/studio-beta')));
  const differ = here.filter((line) => !there.has(line));
  console.log(
    differ.length || here.length !== there.size
      ? `FAIL: the copy builds something else:\n${differ.join('\n')}`
      : `the copy builds the same ${here.length} files, byte for byte`
  );
  if (differ.length || here.length !== there.size) process.exitCode = 1;
}
