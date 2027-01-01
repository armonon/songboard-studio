/* global console, window, document, navigator, setTimeout, fetch, File, DataTransfer, DragEvent, crypto, Blob -- some of it runs in the page */
/* eslint-disable no-console */
// In Chrome (muted, a fake microphone), on a server of this Mac only:
//   1. the studio itself makes four projects, and what each would take in an account is read;
//   2. two browser profiles share one fake account (kept here, in Node): a project goes
//      across, an upload is killed by closing the page and resumes, both edit, both are kept;
//   3. two tabs of one profile sync at once, and a sync runs while the studio has the
//      project open, with the change to shell/session.js below put in by the dev server.
// Without arguments the audio is generated (tones, clicks, Chrome's fake microphone). Given
// song files, it also measures them: brought in as 16-bit WAV at 48 and 44.1 kHz, as they are,
// and recorded as a take by the studio from a stand-in microphone that plays the first.
//   node src/studio-next/cloud/tools/run.mjs [song ...]
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { HEADERS } from '../../app/headers.js';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';
import { createFakeBackend } from '../fakeBackend.js';

let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** A 16-bit WAV. `at(t, c)`: channel c's sample at `t` seconds. */
function wav(seconds, at, rate = 44100) {
  const frames = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + frames * 4);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames * 2; i += 1)
    buffer.writeInt16LE(Math.round(at(Math.floor(i / 2) / rate, i % 2) * 30000), 44 + i * 2);
  return buffer;
}
const drums = wav(8, (t) => (t % 0.5 < 0.03 ? Math.sin(2 * Math.PI * 150 * t) : 0));
const vocals = wav(8, (t, c) => 0.4 * Math.sin(2 * Math.PI * (c ? 1553 : 987) * t));
const song = wav(180, (t, c) => 0.3 * Math.sin(2 * Math.PI * (c ? 331 : 220) * t));

// What the shell has to do for sync to leave an open project alone (see the status file).
const SESSION_CHANGE = [
  [
    "import { change, redo, startHistory, undo } from './history.js';",
    "import { holdOpen } from '../cloud/locks.js';\nimport { change, redo, startHistory, undo } from './history.js';",
  ],
  [
    'let versionAt = 0; // when',
    'let hold = null; // tells sync this tab has the project open\n  let versionAt = 0; // when',
  ],
  [
    'function show(history, at, lost = []) {',
    'function show(history, at, lost = [], held = holdOpen(history.now.id)) {\n    hold?.release();\n    hold = held;',
  ],
  [
    'await writing;\n    const found = await store.load(id);\n    if (!found) return false;',
    'await writing;\n    const held = holdOpen(id);\n    await held.held;\n    const found = await store.load(id);\n    if (!found) {\n      held.release();\n      return false;\n    }',
  ],
  [
    "if (ok !== 'ok') {\n      set({ problem: ok });",
    "if (ok !== 'ok') {\n      held.release();\n      set({ problem: ok });",
  ],
  ['show(history, found.seq, found.lost);', 'show(history, found.seq, found.lost, held);'],
];

const songs = process.argv.slice(2);
const scratch = mkdtempSync(path.join(os.tmpdir(), 'cloud-run-'));
const cut = (from, rate, name) => {
  const to = path.join(scratch, name);
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-ss', '30', '-t', '60', '-i', from],
    ...['-ac', '2', '-ar', String(rate), '-c:a', 'pcm_s16le', to],
  ]);
  return to;
};

const server = await createServer({
  configFile: path.join(repoRoot, 'vite.config.studio.js'),
  // Isolated as the build is; its content policy would stop the dev server's own scripts.
  server: {
    host: '127.0.0.1',
    port: 4466, // the next free one if something has it
    headers: Object.fromEntries(
      Object.entries(HEADERS).filter(([name]) => name.startsWith('Cross-Origin'))
    ),
  },
  logLevel: 'error',
  // A dev server runs effects twice under StrictMode, so Bring in would take each file twice;
  // the built studio does not. It is left out here.
  plugins: [
    {
      name: 'no-strict-mode',
      enforce: 'pre',
      transform: (code, id) =>
        id.endsWith('studio-next/app/main.jsx')
          ? code.replace('<StrictMode>', '<>').replace('</StrictMode>', '</>')
          : null,
    },
    {
      name: 'session-holds-the-open-project',
      enforce: 'pre',
      transform: (code, id) => {
        // Left out once the shell holds the open project itself.
        if (!id.endsWith('studio-next/shell/session.js') || code.includes('holdOpen')) return null;
        return SESSION_CHANGE.reduce((text, [from, to]) => {
          if (!text.includes(from)) throw new Error(`session.js no longer has: ${from}`);
          return text.replace(from, to);
        }, code);
      },
    },
  ],
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const studio = `${origin}/studio/next`;
// A page of the same origin with nothing running on it, to work on the databases from.
const quiet = `${origin}/@fs${repoRoot}/src/studio-next/cloud/backend.md`;
const launch = (more = []) =>
  chromium.launch({
    executablePath: chromePath(),
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      ...more,
    ],
  });
const browser = await launch();
let singer = null; // a second Chrome whose microphone plays a song
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);

const account = createFakeBackend();
const problems = [];
async function device(chrome = browser) {
  const context = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['microphone']);
  // Bytes cross between the page and Node as base64.
  await context.exposeFunction('account', async (op, args) => {
    const given = args.map((a) =>
      a && typeof a === 'object' && a.base64 !== undefined ? Buffer.from(a.base64, 'base64') : a
    );
    const result = await account[op](...given);
    return result instanceof Uint8Array
      ? { base64: Buffer.from(result).toString('base64') }
      : (result ?? null);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto(studio, { waitUntil: 'networkidle' });
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const status = (page, text) =>
  page.waitForFunction(
    (want) => document.querySelector('.sb-status strong')?.textContent === want,
    text
  );
const drop = (page, files) =>
  page.evaluate(
    async (list) => {
      const transfer = new DataTransfer();
      for (const { name, data } of list) {
        const bytes = await (await fetch(`data:audio/wav;base64,${data}`)).arrayBuffer();
        transfer.items.add(new File([bytes], name, { type: 'audio/wav' }));
      }
      window.dispatchEvent(
        new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
      );
    },
    files.map(([name, bytes]) => ({ name, data: bytes.toString('base64') }))
  );
async function bringIn(page, files) {
  await drop(page, files);
  await page.waitForURL(`${studio}/bring-in`);
  await page.waitForFunction(() => /BPM/.test(document.querySelector('.sb-status')?.textContent));
  await button(page, 'Make the project').click();
  await page.waitForURL(`${studio}/record`);
  await page.locator('.sb-track').nth(files.length).waitFor({ timeout: 180000 });
  await pause(1500); // its save
}

/** The sync layer in the page, over the account in Node. Leaves window.cloud. */
async function connect(page, name) {
  await page.goto(quiet);
  await page.evaluate(
    async ([root, deviceName]) => {
      const from = (file) => import(/* @vite-ignore */ `/@fs${root}/src/studio-next/${file}`);
      const [sync, local, manifest, store, pack] = await Promise.all(
        ['sync', 'localProjects', 'manifest', '../shell/store', 'pack'].map((name) =>
          from(`cloud/${name}.js`)
        )
      );
      const toBase64 = (bytes) =>
        new Promise((done) => {
          const reader = new window.FileReader();
          reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1));
          reader.readAsDataURL(new Blob([bytes]));
        });
      const fromBase64 = async (text) =>
        new Uint8Array(
          await (await fetch(`data:application/octet-stream;base64,${text}`)).arrayBuffer()
        );
      const backend = Object.fromEntries(
        ['missing', 'put', 'get', 'head', 'heads', 'swap', 'remove', 'erase'].map((op) => [
          op,
          async (...args) => {
            const sent = await Promise.all(
              args.map(async (a) => (a instanceof Uint8Array ? { base64: await toBase64(a) } : a))
            );
            const result = await window.account(op, sent);
            return result?.base64 === undefined ? result : fromBase64(result.base64);
          },
        ])
      );
      const projects = local.createLocalProjects();
      window.cloud = {
        packAudio: pack.packAudio,
        unpackAudio: pack.unpackAudio,
        local: projects,
        describe: manifest.describe,
        namedBy: manifest.namedBy,
        store: store.createStore(),
        sync: sync.createSync({
          backend,
          local: projects,
          state: sync.createSyncState(window.localStorage),
          device: deviceName,
        }),
      };
    },
    [repoRoot, name]
  );
}

/** What each project on the page's device would take in an account. */
const sizes = (page) =>
  page.evaluate(async () => {
    const out = [];
    for (const id of await window.cloud.local.ids()) {
      const mine = await window.cloud.local.read(id);
      const { manifest, blobs } = await window.cloud.describe(mine);
      const parts = new Set(Object.values(manifest.parts).flat());
      let documents = new Blob([JSON.stringify(manifest)]).size;
      let audio = 0;
      let sent = 0;
      let wrong = 0;
      const ways = [0, 0, 0, 0]; // as it is, FLAC, packed floats, FLAC of browser 16 bit
      for (const [name, bytes] of blobs) {
        if (parts.has(name)) {
          documents += bytes.length;
          continue;
        }
        const stored = window.cloud.packAudio(bytes);
        const back = window.cloud.unpackAudio(stored);
        if (back.length !== bytes.length || back.some((v, i) => v !== bytes[i])) wrong += 1;
        ways[stored[0]] += 1;
        audio += bytes.length;
        sent += stored.length;
      }
      const sides = Object.values(manifest.audio).flatMap((a) =>
        a.channels.map(() => a.frames / a.rate)
      );
      const minutes = sides.reduce((sum, s) => sum + s, 0) / 60; // of single channels
      out.push({ documents, audio, sent, wrong, ways, minutes, blobs: blobs.size + 1 });
    }
    return out;
  });

const HEAD =
  '\nwhat | documents | audio kept | audio sent | MB a minute of one channel, kept and sent | pieces: FLAC, packed floats, as they are | every sample back';
function row(what, p) {
  const per = (bytes) => (p.minutes ? (bytes / 1e6 / p.minutes).toFixed(2) : '-');
  console.log(
    `${what} | ${p.documents} B | ${p.audio} B | ${p.sent} B | ${per(p.audio)} and ${per(p.sent)} | ${p.ways[1] + p.ways[3]}, ${p.ways[2]}, ${p.ways[0]} | ${p.wrong ? `NO, ${p.wrong} pieces differ` : 'yes'}`
  );
  if (p.wrong) failed += 1;
}

/** One take of `seconds`, sung into the studio's own recorder. */
async function take(page, seconds) {
  await page.getByRole('button', { name: /Sing or play/ }).click();
  await page.waitForURL(`${studio}/record`);
  await status(page, 'Ready');
  await button(page, 'Record').click();
  await status(page, 'Recording take 1');
  await pause(seconds * 1000);
  await button(page, 'Stop recording').click();
  await status(page, 'Ready');
  await pause(1500);
}

try {
  // ------------------------------------------------------------ what a project takes
  const made = [
    [
      'the starter beat (no recorded audio)',
      async (page) => {
        await page.getByRole('button', { name: /Make a beat/ }).click();
        await page.waitForURL(`${studio}/make`);
        await status(page, 'Playing');
        await pause(2500);
      },
    ],
    [
      'two 8 s files brought in',
      (page) =>
        bringIn(page, [
          ['Harbour - Drums.wav', drums],
          ['Harbour - Vocals.wav', vocals],
        ]),
    ],
    ['one 3 min stereo file brought in', (page) => bringIn(page, [['Long song.wav', song]])],
    ['one take, Chrome’s own stand-in microphone', (page) => take(page, 13)],
  ];
  songs.forEach((from, n) => {
    const at48 = () => cut(from, 48000, `song${n}-48.wav`);
    made.push(
      [
        `song ${n + 1}, 16-bit WAV at 48 kHz`,
        (page) => bringIn(page, [['Song.wav', readFileSync(at48())]]),
      ],
      [
        `song ${n + 1}, 16-bit WAV at 44.1 kHz (resampled on the way in)`,
        (page) => bringIn(page, [['Song.wav', readFileSync(cut(from, 44100, `song${n}.wav`))]]),
      ],
      [
        `song ${n + 1}, the ${path.extname(from).slice(1)} file itself (whole)`,
        (page) => bringIn(page, [[`Song${path.extname(from)}`, readFileSync(from)]]),
      ]
    );
  });
  const devices = [];
  console.log(HEAD);
  for (const [what, make] of made) {
    const page = await device();
    await make(page);
    await connect(page, `Device ${devices.length + 1}`);
    for (const p of await sizes(page)) row(what, p);
    devices.push(page);
  }
  for (const [n, from] of songs.entries()) {
    singer = await launch([`--use-file-for-fake-audio-capture=${cut(from, 48000, `mic${n}.wav`)}`]);
    const page = await device(singer);
    await take(page, 40);
    await connect(page, 'Singer');
    for (const p of await sizes(page))
      row(`song ${n + 1}, a take recorded by the studio from a stand-in microphone playing it`, p);
    await singer.close();
  }

  // ------------------------------------------------------------ two browsers, one account
  console.log('');
  let a = devices[2]; // the three-minute song: many pieces to upload
  let puts = 0;
  let killed;
  const closing = new Promise((done) => (killed = done));
  account.fault = async (op, when) => {
    if (op === 'put' && when === 'after' && (puts += 1) === 20) {
      killed();
      await pause(2000); // the page is closed while this answer is on its way
    }
  };
  a.evaluate(() => window.cloud.sync.all()).catch(() => {});
  await closing;
  const context = a.context();
  await a.close();
  await pause(2500);
  account.fault = () => {};
  const kept = account.blobs.size;
  check(
    account.projects.size === 0,
    'a page closed during an upload leaves no half project in the account',
    `${kept} pieces had arrived`
  );
  a = await context.newPage();
  await connect(a, 'Laptop');
  account.uploads.length = 0;
  const [sent] = await a.evaluate(() => window.cloud.sync.all());
  check(
    sent.outcome === 'pushed' && account.blobs.size === kept + account.uploads.length,
    'it resumes, sending only what had not arrived',
    `${account.uploads.length} more`
  );
  const b = await device();
  await connect(b, 'Desk');
  const id = sent.id;
  check(
    (await b.evaluate(() => window.cloud.sync.all()))[0].outcome === 'pulled',
    'the other browser gets the project'
  );
  const sound = (page, key) =>
    page.evaluate(async (project) => {
      const found = await window.cloud.local.read(project);
      if (!found) return null;
      const audio = [];
      for (const [take, t] of found.takes)
        for (const side of t.sides)
          audio.push(
            `${take}:${Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', side))).join('')}`
          );
      return `${found.doc.name}|${found.doc.tempoMap[0].bpm}|${audio.sort().join()}`;
    }, key);
  check((await sound(a, id)) === (await sound(b, id)), 'with the same audio, sample for sample');
  const edit = (page, bpm) =>
    page.evaluate(
      async ([project, tempo]) => {
        const found = await window.cloud.store.load(project);
        const doc = {
          ...found.doc,
          tempoMap: [{ beat: 0, bpm: tempo }],
          updatedAt: found.doc.updatedAt + 1,
        };
        return window.cloud.store.save(doc, found.seq + 1, found);
      },
      [id, bpm]
    );
  await edit(a, 101);
  await edit(b, 137);
  await a.evaluate(() => window.cloud.sync.all());
  const result = await b.evaluate((project) => window.cloud.sync.project(project), id);
  check(
    result.outcome === 'both-kept',
    'both changed it: both are kept, and it says so',
    result.copy?.name
  );
  await a.evaluate(() => window.cloud.sync.all());
  const both = async (page) =>
    [await sound(page, id), await sound(page, result.copy.id)].join('\n');
  const onA = await both(a);
  check(
    onA === (await both(b)) && onA.includes('|101|') && onA.includes('|137|'),
    'both browsers then hold the two, one at 101 BPM and one at 137'
  );

  // ------------------------------------------------------------ two tabs of one browser
  const second = await a.context().newPage();
  await connect(second, 'Laptop');
  await edit(a, 111);
  let release;
  const gate = new Promise((done) => (release = done));
  let reached;
  const first = new Promise((done) => (reached = done));
  let calls = 0;
  account.fault = async (op) => {
    calls += 1;
    if (op === 'swap') {
      reached();
      await gate;
    }
  };
  const one = a.evaluate((project) => window.cloud.sync.project(project), id);
  await first;
  const before = calls;
  const two = second.evaluate((project) => window.cloud.sync.project(project), id);
  await pause(1000);
  const waiting = await second.evaluate(async () =>
    (await navigator.locks.query()).pending.map((l) => l.name)
  );
  check(
    calls === before && waiting.includes('songboard-sync-local'),
    'a second tab waits while the first syncs'
  );
  release();
  const both2 = [(await one).outcome, (await two).outcome];
  account.fault = () => {};
  check(both2.join() === 'pushed,same', 'and then finds nothing left to do', both2.join(', '));
  await second.close();

  // ------------------------------------------------------------ the project open in the studio
  const tempoOf = (page) =>
    page.evaluate(async (p) => (await window.cloud.local.read(p)).doc.tempoMap[0].bpm, id);
  await b.evaluate(() => window.cloud.sync.all());
  await b.evaluate((p) => window.cloud.store.setCurrent(p), id);
  const open = await b.context().newPage();
  open.on('pageerror', (e) => problems.push(String(e)));
  await open.goto(`${studio}/record`, { waitUntil: 'networkidle' });
  await open.locator('.sb-track').first().waitFor();
  await edit(a, 122);
  await a.evaluate((project) => window.cloud.sync.project(project), id);
  const held = await b.evaluate((project) => window.cloud.sync.project(project), id);
  check(
    held.outcome === 'open-here' && (await tempoOf(b)) === 111,
    'open in the studio: what changed elsewhere is not written into it',
    held.outcome
  );
  await open.close();
  await pause(500);
  const then = await b.evaluate((project) => window.cloud.sync.project(project), id);
  check(
    then.outcome === 'pulled' && (await tempoOf(b)) === 122,
    'once the studio is closed it arrives',
    then.outcome
  );
  check(problems.length === 0, 'no errors on the pages', problems.slice(0, 5).join(' / '));
} catch (error) {
  failed += 1;
  console.log(`FAIL  the run stopped: ${error.message.split('\n').slice(0, 6).join(' ')}`);
} finally {
  await browser.close();
  await singer?.close().catch(() => {});
  await server.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
