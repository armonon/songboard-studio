// A long run of the real app at /studio/next, counting Chrome's underruns. Build first:
//   npx vite build --config vite.config.studio.js
//   node wasm/engine/test/chrome-soak.mjs mix       16 tracks, two effects each, on Mix, looped
//   node wasm/engine/test/chrome-soak.mjs record    16 recorded tracks and the beat on Record,
//                                                   with one take being recorded throughout
// SECONDS=600. FINE=1 gives the audio thread a fine clock (costs one core). The sound goes to
// the real output 60 dB down, so the stream is neither muted nor digital silence; the
// "microphone" is the app's own output 21.3 ms later. Generated audio only.
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../../src/studio-next/mock/tools/browser.mjs';
import { loopBack } from '../../../src/studio-next/record/tools/loopback.mjs';
import { summariseStats } from '../../../src/studio-next/engine/loadMeter.js';
import { M } from '../../../src/studio-next/engine/engineProtocol.js';

const RUN = process.argv[2] === 'record' ? 'record' : 'mix';
const SECONDS = Number(process.env.SECONDS) || 600;
const FINE = process.env.FINE === '1';
const PORT = 4463;
const TRACKS = 16;

/** In the page, first: what reaches the speakers is 60 dB down. */
function quieten() {
  const connect = AudioNode.prototype.connect;
  const gains = new Map();
  AudioNode.prototype.connect = function (target, ...rest) {
    if (!(target instanceof AudioDestinationNode)) return connect.call(this, target, ...rest);
    let gain = gains.get(target);
    if (!gain) {
      gain = target.context.createGain();
      gain.gain.value = 0.001;
      connect.call(gain, target);
      gains.set(target, gain);
    }
    connect.call(this, gain);
    return target;
  };
}

/** In the page: keeps hold of every context and engine node, without the app knowing. */
function watch() {
  const tap = (window.__soak = { contexts: [], nodes: [] });
  const Context = window.AudioContext;
  window.AudioContext = class extends Context {
    constructor(...args) {
      super(...args);
      tap.contexts.push(this);
    }
  };
  const Node = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends Node {
    constructor(context, name, options) {
      super(context, name, options);
      if (name !== 'sattari-engine') return;
      const held = { node: this, context, stats: null, origin: null, sent: {}, peak: 0 };
      held.analyser = context.createAnalyser();
      held.analyser.fftSize = 2048;
      AudioNode.prototype.connect.call(this, held.analyser);
      this.port.addEventListener('message', ({ data }) => {
        if (data.type === 'stats') held.stats = data;
        else if (data.type === 'origin') held.origin = data.frame;
      });
      const post = this.port.postMessage.bind(this.port);
      this.port.postMessage = (message, ...rest) => {
        held.sent[message.type] = (held.sent[message.type] || 0) + 1;
        // The engine's own state, which the page shares with the audio thread.
        if (message.type === 'init' && message.shared)
          held.mirror = new Float64Array(message.shared.mirror, 8);
        return post(message, ...rest);
      };
      tap.nodes.push(held);
    }
  };
}

const server = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', 'preview', '--config', 'vite.config.studio.js'].concat([
    '--port',
    String(PORT),
    '--strictPort',
  ]),
  { cwd: repoRoot, stdio: 'ignore' }
);
const base = `http://127.0.0.1:${PORT}/studio/next`;
const load = () =>
  os
    .loadavg()
    .map((n) => n.toFixed(1))
    .join(' ');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const busiest = () =>
  execFileSync('ps', ['-Arco', 'pcpu=,comm='], { encoding: 'utf8' })
    .split('\n')
    .slice(0, 6)
    .map((line) => line.trim().replace(/\s+/, '% '))
    .join(', ');

let browser;
try {
  for (let i = 0; i < 100; i += 1) {
    if (
      await fetch(base).then(
        (r) => r.ok,
        () => false
      )
    )
      break;
    await sleep(100);
  }
  browser = await chromium.launch({
    executablePath: chromePath(),
    ignoreDefaultArgs: ['--mute-audio'],
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['microphone']);
  await context.addInitScript(quieten);
  await context.addInitScript(loopBack, 0.0213);
  await context.addInitScript(watch);
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => {
    const fell = m.type() === 'warning' && /engine/i.test(m.text());
    if (m.type() === 'error' || fell) problems.push(m.text());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  console.log(
    `${RUN}: ${SECONDS} s, ${os.cpus()[0].model}, ${os.cpus().length} cores, Chrome ${browser.version()} headless, fine clock ${FINE ? 'on' : 'off'}, load ${load()}`
  );

  // A project made by the app, then filled in its own store with 16 recorded tracks.
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: RUN === 'mix' ? /Sing or play/ : /Make a beat/ }).click();
  await sleep(3000);
  await page.evaluate(
    async ({ count, passes, beat }) => {
      const open = (name) =>
        new Promise((done, fail) => {
          const made = indexedDB.open(name, 1);
          made.onupgradeneeded = () => {
            made.result.createObjectStore('recordings', { keyPath: 'id' });
            made.result.createObjectStore('chunks', { keyPath: ['rec', 'i'] });
          };
          made.onsuccess = () => done(made.result);
          made.onerror = () => fail(made.error);
        });
      const rate = 48000;
      const seconds = 32; // 16 bars at 120
      const takes = await open('songboard-recordings');
      await new Promise((done) => {
        const tx = takes.transaction(['recordings', 'chunks'], 'readwrite');
        tx.objectStore('recordings').put({ id: 'soak', project: 'soak', rate, done: true });
        for (let i = 0; i < seconds; i += 1) {
          // A voice-like line: six harmonics, a new note each half second, with gaps.
          const data = new Float32Array(rate);
          for (let n = 0; n < rate; n += 1) {
            const t = i + n / rate;
            const note = [57, 60, 64, 62, 0, 69, 65, 55][Math.floor(t * 2) % 8];
            if (!note) continue;
            const w = 2 * Math.PI * 440 * 2 ** ((note - 69) / 12) * t;
            for (let h = 1; h <= 6; h += 1) data[n] += (0.08 * Math.sin(w * h)) / h;
          }
          tx.objectStore('chunks').put({ rec: 'soak', i, data });
        }
        tx.oncomplete = done;
      });
      const db = await open('songboard-projects');
      const all = (store) =>
        new Promise((done) => {
          db.transaction(store).objectStore(store).getAll().onsuccess = (e) =>
            done(e.target.result);
        });
      const [row] = await all('projects');
      const effect = (fx, values) => ({ id: `${fx}-soak`, fx, on: true, values });
      const tracks = Array.from({ length: count }, (_, t) => ({
        id: `soak-${t + 1}`,
        name: `Track ${t + 1}`,
        kind: 'voice',
        mute: false,
        solo: false,
        takes: Array.from({ length: passes }, (_u, k) => ({
          n: k + 1,
          name: `Take ${k + 1}`,
          audio: 'soak',
          from: 1 + 16 * k,
          to: 17 + 16 * k,
          skip: 0,
          shift: 0,
          peaks: Array(64).fill(0.5),
        })),
        edges: Array.from({ length: passes + 1 }, (_u, k) => 1 + 16 * k),
        pick: Array.from({ length: passes }, (_u, k) => k + 1),
      }));
      row.doc.record = { beat, tracks };
      row.doc.make.loop = true;
      row.doc.tempoMap = [{ beat: 0, bpm: 120 }]; // so 16 bars are the 32 s of audio
      row.doc.mix = {
        master: { level: -6 },
        tracks: Object.fromEntries(
          tracks.map((t) => [
            t.id,
            {
              level: -12,
              pan: 0,
              mute: false,
              solo: false,
              leaveAlone: false,
              chain: [
                effect('tone', {
                  low: 2,
                  mid: -2,
                  high: 1,
                  lowBelow: 120,
                  midAt: 1200,
                  highAbove: 6000,
                }),
                effect('squash', { startsAt: -24, ratio: 3, attack: 10, release: 120 }),
              ],
            },
          ])
        ),
      };
      await new Promise((done) => {
        const tx = db.transaction(['projects', 'history'], 'readwrite');
        tx.objectStore('projects').put(row);
        tx.objectStore('history').put({ id: row.id, seq: row.seq, past: [], future: [] });
        tx.oncomplete = done;
      });
      for (const key of Object.keys(localStorage))
        if (/journal/i.test(key)) localStorage.removeItem(key);
    },
    {
      count: TRACKS,
      passes: RUN === 'mix' ? 1 : Math.ceil(SECONDS / 32) + 1,
      beat: RUN === 'record',
    }
  );
  // Straight to the screen's own address: a plain reload opens the app's first screen.
  await page.goto(`${base}/${RUN}`, { waitUntil: 'networkidle' });

  if (process.env.SHOT) {
    await sleep(3000);
    await page.screenshot({ path: process.env.SHOT });
    console.log((await page.locator('body').innerText()).slice(0, 800), problems);
  }
  if (RUN === 'mix') {
    await button('Play').click();
  } else {
    await page.waitForFunction(() => {
      const found = document.querySelector('.sb-record');
      return found && !found.disabled;
    });
    await button('Record').dispatchEvent('click'); // 16 tracks cover it at this size
  }
  await sleep(8000); // loading, the count-in

  if (FINE)
    await page.evaluate(() => {
      const code =
        'onmessage=({data})=>{const t=new Float64Array(data);for(;;)t[0]=performance.now()}';
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const buffer = new SharedArrayBuffer(8);
      new Worker(url).postMessage(buffer);
      for (const held of window.__soak.nodes) held.node.port.postMessage({ type: 'clock', buffer });
    });

  const read = () =>
    page.evaluate(() => ({
      contexts: window.__soak.contexts.map((c) => ({
        state: c.state,
        time: c.currentTime,
        rate: c.sampleRate,
        base: c.baseLatency,
        out: c.outputLatency,
        events: c.playbackStats?.underrunEvents ?? null,
        seconds: c.playbackStats?.underrunDuration ?? null,
        total: c.playbackStats?.totalDuration ?? null,
      })),
      nodes: window.__soak.nodes.map((held) => {
        const data = new Float32Array(held.analyser.fftSize);
        held.analyser.getFloatTimeDomainData(data);
        held.peak = Math.max(held.peak, ...data.map(Math.abs));
        // Tracks 0 to 2 are Make's instruments, 3 plays the takes (on Mix: its own tracks).
        held.tracks ||= [0, 0, 0, 0];
        if (held.mirror)
          held.tracks = held.tracks.map((v, t) => Math.max(v, held.mirror[32 + 2 * t]));
        return { context: window.__soak.contexts.indexOf(held.context), peak: held.peak };
      }),
    }));
  await page.evaluate(() => {
    for (const held of window.__soak.nodes) held.node.port.postMessage({ type: 'resetStats' });
  });
  let last = await read();
  const first = last;
  const started = Date.now();
  let next = 0;
  while (Date.now() - started < SECONDS * 1000) {
    await sleep(1000);
    const now = await read();
    const at = Math.round((Date.now() - started) / 1000);
    now.contexts.forEach((c, i) => {
      const before = last.contexts[i];
      if (before && c.events > before.events)
        console.log(
          `  ${at} s: context ${i} underrun +${c.events - before.events} (${((c.seconds - before.seconds) * 1000).toFixed(1)} ms) at context time ${c.time.toFixed(1)}; load ${load()}; busiest: ${busiest()}`
        );
    });
    last = now;
    if (at >= next) {
      next += 60;
      console.log(
        `  ${at} s: load ${load()}; peaks ${now.nodes.map((n) => n.peak.toFixed(2)).join(' ')}; busiest: ${busiest()}`
      );
    }
  }

  const nodes = await page.evaluate(() =>
    window.__soak.nodes.map((held) => ({
      context: window.__soak.contexts.indexOf(held.context),
      origin: held.origin,
      sent: held.sent,
      mirror: held.mirror && Array.from(held.mirror.subarray(0, 32)),
      peak: held.peak,
      tracks: held.tracks,
      stats: held.stats && {
        ...held.stats,
        histogram: Array.from(held.stats.histogram),
        callGaps: Array.from(held.stats.callGaps),
      },
    }))
  );
  console.log(`after ${SECONDS} s, load ${load()}`);
  last.contexts.forEach((c, i) => {
    const before = first.contexts[i];
    console.log(
      `context ${i}: ${c.state}, ${c.rate} Hz, base latency ${(c.base * 1000).toFixed(1)} ms, output ${(c.out * 1000).toFixed(1)} ms; Chrome playbackStats over the run: ${c.events === null ? 'not available' : `${c.events - before.events} underruns, ${((c.seconds - before.seconds) * 1000).toFixed(1)} ms of ${(c.total - before.total).toFixed(0)} s`}`
    );
  });
  for (const node of nodes) {
    const rate = last.contexts[node.context].rate;
    const s = summariseStats(node.stats, rate);
    if (!s) continue;
    const when = (frame) => ((frame + node.origin) / rate).toFixed(2);
    const pairs = (list) => {
      const out = [];
      for (let i = 0; i < list.length; i += 2)
        out.push(`${list[i + 1].toFixed(1)} ms at ${when(list[i])}`);
      return `${out.length}${out.length ? ` (${out.slice(0, 40).join(', ')})` : ''}`;
    };
    console.log(
      `engine on context ${node.context}: peak ${node.peak.toFixed(2)} (first four tracks ${node.tracks?.map((v) => v.toFixed(2)).join(' ')}), ${node.sent.rackCreate || 0} effects made, ${node.sent.sourceEnd || 0} sources loaded; ${s.blocks} blocks, mean ${s.meanMs?.toFixed(3)} ms of ${s.budgetMs.toFixed(3)}, max ${s.maxMs.toFixed(2)} ms, over budget ${s.overBudget}${s.fineClock ? `, p50 ${s.p50Ms?.toFixed(3)} p99 ${s.p99Ms?.toFixed(3)} ms` : ' (1 ms clock)'}`
    );
    console.log(
      `  blocks at three quarters of their time or more, at context time: ${pairs(node.stats.slow)}`
    );
    console.log(
      `  waits of 15 ms or more between callbacks: ${pairs(node.stats.longCalls)}; longest ${s.longestCallMs.toFixed(1)} ms`
    );
    const m = node.mirror;
    if (m)
      console.log(
        `  the engine says: dropped clip blocks ${m[M.droppedBlocks]}, late commands ${m[M.lateCommands]}, queue full ${m[M.queueFull]}, effects refused ${m[M.fxRefused]}, loop wraps ${m[M.loopWraps]}, take frames lost ${m[M.recLost]}`
      );
    console.log(
      `  audio clock against wall clock: ${s.steps.length} lasting steps, ${s.lostMs.toFixed(1)} ms`
    );
  }
  if (RUN === 'record') {
    await button('Stop recording').dispatchEvent('click');
    await sleep(3000);
    const take = await page.evaluate(async () => {
      const db = await new Promise((done) => {
        indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
      });
      const all = (store) =>
        new Promise((done) => {
          db.transaction(store).objectStore(store).getAll().onsuccess = (e) =>
            done(e.target.result);
        });
      const made = (await all('recordings')).find((r) => r.id !== 'soak');
      if (!made) return null;
      let frames = 0;
      let peak = 0;
      for (const chunk of await all('chunks'))
        if (chunk.rec === made.id) {
          frames += chunk.data.length;
          for (const v of chunk.data) peak = Math.max(peak, Math.abs(v));
        }
      return { seconds: frames / made.rate, peak };
    });
    console.log(
      take ? `the take: ${take.seconds.toFixed(1)} s, loudest ${take.peak.toFixed(2)}` : 'NO TAKE'
    );
  }
  console.log(problems.length ? `page problems:\n  ${problems.join('\n  ')}` : 'no page errors');
} finally {
  await browser?.close();
  server.kill();
}
