// The studio as its own build, for its own cross-origin isolated origin. vite.config.js (the
// live site) does not read this file.
//
//   npx vite build --config vite.config.studio.js
//   npx vite preview --config vite.config.studio.js      (http://127.0.0.1:4300/studio)
//
// STUDIO_BETA=1 before either one: the online beta. The new studio only, in its own folder.
/* global process */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { BETA_HEADERS, HEADERS, headersFile } from './src/studio-next/app/headers.js';
import { LICENCE_CONFIRMED } from './src/studio-next/app/source.js';

const repo = path.dirname(fileURLToPath(import.meta.url));
const at = (...parts) => path.join(repo, ...parts);
const app = at('src/studio-next/app');
const beta = process.env.STUDIO_BETA === '1';
const outDir = at(beta ? '.local-data/studio-beta' : '.local-data/studio-dist');
// Not inside outDir: the list of source files is for the report, not for publishing.
const metaDir = at(beta ? '.local-data/studio-beta-meta' : '.local-data/studio-meta');

// Which source this is: VERSION in an exported copy of the source, else the commit.
function version() {
  if (existsSync(at('VERSION'))) return readFileSync(at('VERSION'), 'utf8').trim();
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  try {
    return (
      git('rev-parse', '--short=10', 'HEAD') + (git('status', '--porcelain') ? '-changed' : '')
    );
  } catch {
    return 'unknown';
  }
}

// Module of the main site -> what the studio build uses instead. Keys are repository paths.
export const REPLACED = {
  'src/data/siteSeo.js': 'stubs/siteSeo.js',
  'src/utils/seo.tsx': 'stubs/seo.jsx',
  'src/utils/siteMeasurement.js': 'stubs/siteMeasurement.js',
  'src/suite/suiteKit.js': 'stubs/suiteKit.js',
  'src/suite/SuiteUi.jsx': 'stubs/SuiteUi.js',
  'src/components/stems/ToolFeedback.jsx': 'stubs/nothing.js',
  'src/components/ToolReferenceLink.jsx': 'stubs/nothing.js',
  'src/components/studio/StudioInstallMetadata.jsx': 'stubs/nothing.js',
  'src/pwa/SattariAppMetadata.jsx': 'stubs/nothing.js',
  'src/pwa/studioPwa.js': 'pwa.js',
  ...(beta && {
    'src/studio-next/app/routes.js': 'beta/routes.js',
    'src/utils/abletonExport/abletonPack.js': 'beta/noAbletonPack.js',
  }),
};

// Files from public/ that the studio needs. Everything else in public/ stays out.
const PUBLIC = [
  'fonts/inter.woff2',
  'fonts/sora.woff2',
  'images/stemdeck',
  'audio-codec-credits.txt',
  ...(beta
    ? []
    : ['images/sattari-app', 'audio/sattari-practice-demo.wav', 'stem-separator-credits.txt']),
];

const modules = new Set();

function studioModules() {
  return {
    name: 'studio-modules',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      if (source === '@huggingface/transformers' && importer.endsWith('lyricWhisper.worker.js'))
        return path.join(app, 'transformers.js');
      const found = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!found) return null;
      const relative = path.relative(repo, found.id).split(path.sep).join('/');
      return REPLACED[relative] ? path.join(app, REPLACED[relative]) : null;
    },
    moduleParsed(info) {
      modules.add(info.id);
    },
  };
}

const walk = (dir, base = dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? walk(full, base)
      : [path.relative(base, full).split(path.sep).join('/')];
  });

// The licence file of every npm package in the build, appended to the shipped notice.
// The licence files of the code compiled into sattari-fx-models.wasm.
const VENDORED = [
  'LICENSE',
  'eigen/COPYING.MPL2',
  'eigen/COPYING.APACHE',
  'eigen/COPYING.BSD',
  'nlohmann/LICENSE.MIT',
];
const vendoredTexts = () =>
  VENDORED.map(
    (file) =>
      `\n\n---- wasm/dsp/vendor/nam/${file} ----\n\n${readFileSync(at('wasm/dsp/vendor/nam', file), 'utf8')}`
  )
    .concat(
      [
        'src/studio-next/export/vendor/lamejs/LICENSE',
        'src/studio-next/export/vendor/lamejs/COPYING.LESSER',
        'src/studio-next/export/vendor/lamejs/COPYING',
        'src/studio-next/app/licence/OFL.txt',
      ].map((file) => `\n\n---- ${file} ----\n\n${readFileSync(at(file), 'utf8')}`)
    )
    .join('');

function licenceTexts() {
  const folders = new Map();
  for (const id of modules) {
    const at = id.lastIndexOf('/node_modules/');
    if (at < 0 || !path.isAbsolute(id)) continue;
    const rest = id.slice(at + 14).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    folders.set(name, `${id.slice(0, at + 14)}${name}`);
  }
  return [...folders]
    .sort()
    .map(([name, folder]) => {
      const file = readdirSync(folder).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
      const body = file ? readFileSync(path.join(folder, file), 'utf8') : '(no licence file)';
      return `\n\n---- ${name} ----\n\n${body}`;
    })
    .join('');
}

function studioFiles() {
  let failed = false;
  return {
    name: 'studio-files',
    apply: 'build',
    buildEnd(error) {
      failed = Boolean(error);
    },
    closeBundle() {
      // Nothing was written: let the error itself be shown.
      if (failed) return;
      for (const file of PUBLIC)
        cpSync(at('public', file), path.join(outDir, file), { recursive: true });
      for (const [from, to] of [
        ['theme.js', 'theme.js'],
        ['studio.webmanifest', 'studio.webmanifest'],
        ...(beta ? [['beta/404.html', '404.html']] : []),
      ])
        cpSync(path.join(app, from), path.join(outDir, to));
      const licence = (file) => readFileSync(path.join(app, 'licence', file), 'utf8');
      writeFileSync(
        path.join(outDir, 'LICENSE.txt'),
        `${LICENCE_CONFIRMED ? '' : 'PROPOSED licence, not yet confirmed by the owner.\n\n'}${licence('AGPL-3.0.txt')}`
      );
      writeFileSync(
        path.join(outDir, 'NOTICE.txt'),
        licence('NOTICE.md') + licenceTexts() + vendoredTexts()
      );
      writeFileSync(path.join(outDir, '_headers'), headersFile(beta ? BETA_HEADERS : HEADERS));
      if (beta) {
        const manifest = path.join(outDir, 'studio.webmanifest');
        writeFileSync(
          manifest,
          readFileSync(manifest, 'utf8').replaceAll('"/studio', '"/studio/next')
        );
        // A page address opens the app; a missing file is missing, not the app page as a script.
        writeFileSync(
          path.join(outDir, '_redirects'),
          '/assets/* /404.html 404\n/* /index.html 200\n'
        );
      }

      const files = walk(outDir).sort();
      const splitRuntime = files
        .filter((file) => /^assets\/ort-wasm.*jsep.*\.(wasm|mjs)$/.test(file))
        .map((file) => `/${file}`);
      const precache = files.filter(
        (file) =>
          // The two files with the amp models are fetched only by a project that holds a model.
          (/^assets\//.test(file) &&
            !/^assets\/(ort-wasm|sattari-(fx|engine)-models)/.test(file)) ||
          /^(fonts|images)\//.test(file) ||
          file === 'theme.js' ||
          file === 'studio.webmanifest'
      );
      const template = readFileSync(path.join(app, 'sw.js'), 'utf8');
      const hash = createHash('sha256').update(template);
      for (const file of ['index.html', 'theme.js', 'studio.webmanifest', ...precache])
        hash.update(file).update(readFileSync(path.join(outDir, file)));
      const worker = template
        .replace("'__BUILD__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace(
          '/* __PRECACHE__ */ []',
          JSON.stringify(['/', ...precache.map((file) => `/${encodeURI(file)}`)], null, 1)
        )
        .replace('/* __SPLIT_RUNTIME__ */ []', JSON.stringify(splitRuntime));
      writeFileSync(path.join(outDir, 'sw.js'), worker);

      if (!existsSync(metaDir)) mkdirSync(metaDir, { recursive: true });
      writeFileSync(
        path.join(metaDir, 'modules.json'),
        JSON.stringify(
          [...modules]
            .map((id) =>
              id
                .replace(repo + path.sep, '')
                .split(path.sep)
                .join('/')
            )
            .sort(),
          null,
          1
        )
      );
    },
  };
}

export default defineConfig({
  root: app,
  publicDir: false,
  // No .env of the repository is read: nothing from the shop's environment can be built in.
  envDir: app,
  envPrefix: 'STUDIO_PUBLIC_',
  plugins: [studioModules(), react(), studioFiles()],
  // VITE_STUDIO is true only here, so a page can leave main-site content out of the studio.
  define: {
    __SENTRY_DEBUG__: false,
    'import.meta.env.VITE_STUDIO': 'true',
    'import.meta.env.VITE_STUDIO_BETA': String(beta),
    'import.meta.env.VITE_LIVE_SPLIT': JSON.stringify(
      !beta && process.env.VITE_LIVE_SPLIT === '1' ? '1' : '0'
    ),
    'import.meta.env.VITE_STUDIO_VERSION': JSON.stringify(beta ? version() : ''),
  },
  resolve: {
    alias: {
      '@': at('src'),
      '@components': at('src/components'),
      '@pages': at('src/pages'),
      '@utils': at('src/utils'),
      '@context': at('src/context'),
      '@data': at('src/data'),
      '@types': at('src/types'),
    },
  },
  worker: { format: 'es', plugins: () => [studioModules()] },
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
    chunkSizeWarningLimit: 1000,
  },
  esbuild: { drop: ['console'] },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env.STUDIO_PORT) || 4300,
    strictPort: true,
    headers: beta ? BETA_HEADERS : HEADERS,
  },
});
