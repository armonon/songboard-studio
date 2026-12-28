// The switch-over measured in installed Chrome, against a Vite dev server, with generated
// audio. No download, no network.
//   node wasm/engine/test/chrome-switchover.mjs compare          old engine against new, in dB
//   node wasm/engine/test/chrome-switchover.mjs live             new engine: live against export
//   node wasm/engine/test/chrome-switchover.mjs gate [seconds]   16 tracks x 2 effects, live
// CHROMIUM_EXECUTABLE points at Chrome. Output is silent (--mute-audio).
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const [mode = 'compare', seconds = '600'] = process.argv.slice(2);

const server = await createServer({
  server: {
    port: 4450,
    open: false,
    hmr: false,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  logLevel: 'error',
});
await server.listen();
const origin = 'http://localhost:4450';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const load = () =>
  loadavg()
    .map((v) => v.toFixed(1))
    .join(', ');
console.log(`Chrome ${browser.version()}, ${cpus()[0].model}, load average before: ${load()}`);

// Everything below `page.evaluate` runs in the page.
async function setUp() {
  const [Tone, model, effects, store, engine, beats] = await Promise.all([
    // Tone must be the same module instance the studio's own files import.
    fetch('/src/utils/arrangementEngine.js')
      .then((response) => response.text())
      .then((code) => import(code.match(/"(\/node_modules\/\.vite\/deps\/tone\.js[^"]*)"/)[1])),
    import('/src/utils/arrangementModel.js'),
    import('/src/utils/arrangementEffects.js'),
    import('/src/utils/audioProjectStore.js'),
    import('/src/utils/arrangementEngine.js'),
    import('/src/studio-next/project/beatsProject.js'),
  ]);
  const wav = (channels, rate, frames, sample) => {
    const bytes = new ArrayBuffer(44 + frames * channels * 4);
    const view = new DataView(bytes);
    const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, bytes.byteLength - 8, true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 3, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * channels * 4, true);
    view.setUint16(32, channels * 4, true);
    view.setUint16(34, 32, true);
    text(36, 'data');
    view.setUint32(40, frames * channels * 4, true);
    let at = 44;
    for (let i = 0; i < frames; i += 1)
      for (let c = 0; c < channels; c += 1, at += 4) view.setFloat32(at, sample(i, c), true);
    return new Blob([bytes], { type: 'audio/wav' });
  };
  // Tones with harmonics and a beat of noise bursts, one per name.
  const asset = async (seed, { channels = 2, rate = 48000, seconds = 8 } = {}) => {
    let random = seed + 1;
    const hz = 90 + 41 * seed;
    const blob = wav(channels, rate, rate * seconds, (i, c) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const burst = i % (rate / 2) < rate / 20 ? (random / 2147483648 - 1) * 0.08 : 0;
      const t = (i + 7 * c) / rate;
      return (
        0.12 * Math.sin(2 * Math.PI * hz * t) + 0.05 * Math.sin(2 * Math.PI * 7.01 * hz * t) + burst
      );
    });
    return store.putAudioAsset(blob, { name: `gen-${seed}`, duration: seconds });
  };
  const idOf = (saved) => (typeof saved === 'string' ? saved : saved.id);
  return { Tone, model, effects, asset, idOf, engine, beats };
}

async function projects(env) {
  const { model, effects, asset, idOf } = env;
  const stereo = idOf(await asset(1));
  const mono = idOf(await asset(2, { channels: 1 }));
  const slow = idOf(await asset(3, { rate: 44100 }));
  const clip = (id, duration, start, extra = {}) =>
    Object.assign(model.audioClip(id, 'c', duration, start), { sourceDuration: 8 }, extra);
  const track = (clips, extra = {}) => Object.assign(model.audioTrack('t'), { clips }, extra);
  const project = (...tracks) => ({ ...model.emptyArrangement(), tracks });
  const eq = () => ({ ...effects.newEffect('eq'), params: { low: 6, mid: -4, high: 3 } });
  const echo = () => effects.newEffect('echo');
  const fx = (type) => effects.newEffect(type);
  const curve = (pairs) => pairs.map(([time, value]) => ({ time, value }));
  const midi = (start) =>
    project(
      track(
        [
          {
            ...clip('', 4, start),
            kind: 'midi',
            instrument: 'piano',
            notes: [
              { pitch: 'C4', time: 0, duration: 1, velocity: 0.8 },
              { pitch: 'E4', time: 1.01, duration: 0.5, velocity: 0.6 },
              { pitch: 'G3', time: 1.5, duration: 2, velocity: 0.9 },
            ],
          },
        ],
        { kind: 'midi' }
      )
    );
  return {
    'clips, gains, pan, default fades, stereo and mono': project(
      track([clip(stereo, 4, 0), clip(stereo, 2, 4.5, { offset: 1, gain: 70 })]),
      track([clip(mono, 5, 0.5)], { pan: -0.6, gain: 80 })
    ),
    'starts between samples': project(
      track([clip(stereo, 3.00001, 0.1234567, { offset: 0.33333 })]),
      track([clip(mono, 2.7, 1.0000123)], { pan: 0.3 })
    ),
    'long fades, clip and track automation': project(
      track(
        [
          clip(stereo, 5, 0, {
            fadeIn: 1.5,
            fadeOut: 2,
            automation: {
              volume: curve([
                [0, 100],
                [2, 30],
                [5, 100],
              ]),
              pan: curve([
                [0, -1],
                [5, 1],
              ]),
              filter: [],
            },
          }),
        ],
        {
          automation: {
            volume: curve([
              [0, 40],
              [4, 100],
            ]),
          },
        }
      ),
      track([clip(mono, 5, 0)], {
        automation: {
          pan: curve([
            [0, -1],
            [5, 1],
          ]),
        },
      })
    ),
    'clip low-pass automation': project(
      track([
        clip(stereo, 5, 0, {
          automation: {
            volume: [],
            pan: [],
            filter: curve([
              [0, 200],
              [5, 15000],
            ]),
          },
        }),
      ])
    ),
    'split clip with fade curves': project(
      track(model.splitClip(clip(stereo, 6, 0, { fadeIn: 2, fadeOut: 2 }), 1.2345))
    ),
    'clip speed 1.25 and 0.8': project(
      track([clip(stereo, 3, 0, { rate: 1.25 })]),
      track([clip(mono, 3, 1, { rate: 0.8 })])
    ),
    '44.1 kHz file': project(track([clip(slow, 6, 0.25, { offset: 0.5 })])),
    'three-band EQ': project(track([clip(stereo, 4, 0)], { effects: [eq()] })),
    echo: project(track([clip(mono, 3, 0)], { effects: [echo()] })),
    'old Comp': project(
      track([clip(stereo, 4, 0)], {
        effects: [
          { ...fx('comp'), params: { threshold: -30, ratio: 4, attack: 0.01, release: 0.15 } },
        ],
      })
    ),
    'old Space': project(track([clip(stereo, 4, 0)], { effects: [fx('space')] })),
    'old Heat': project(track([clip(stereo, 4, 0)], { effects: [fx('heat')] })),
    'old Image': project(
      track([clip(stereo, 4, 0)], { effects: [{ ...fx('imager'), params: { width: 0.4 } }] })
    ),
    'send to return A (reverb)': project(track([clip(stereo, 4, 0)], { sends: { a: 70, b: 0 } })),
    'send to return B (echo)': project(track([clip(stereo, 4, 0)], { sends: { a: 0, b: 70 } })),
    'MIDI pattern': midi(0.5),
    // The old voice builder rounds differently with position; at zero the two agree.
    'MIDI pattern at zero': midi(0),
  };
}

const dbOf = (a, b) => {
  let diff = 0;
  let level = 0;
  let worst = 0;
  const n = Math.max(a[0].length, b[0].length);
  for (let c = 0; c < 2; c += 1)
    for (let i = 0; i < n; i += 1) {
      const d = (a[c][i] || 0) - (b[c][i] || 0);
      diff += d * d;
      level += (a[c][i] || 0) ** 2;
      worst = Math.max(worst, Math.abs(d));
    }
  return {
    db: diff === 0 ? '-inf (identical)' : (10 * Math.log10(diff / level)).toFixed(1),
    worst: worst.toExponential(1),
    frames: [a[0].length, b[0].length],
  };
};

function aligned(a, b) {
  const n = a[0].length;
  let best = { sum: -Infinity, lag: 0 };
  for (let lag = -600; lag <= 600; lag += 1) {
    let sum = 0;
    for (let i = 600; i < Math.min(n - 600, 96000); i += 1) sum += a[0][i] * b[0][i - lag];
    if (sum > best.sum) best = { sum, lag };
  }
  let diff = 0;
  let old = 0;
  let made = 0;
  for (let c = 0; c < 2; c += 1)
    for (let i = 600; i < n - 600; i += 1) {
      const x = a[c][i];
      const y = b[c][i - best.lag];
      diff += (x - y) ** 2;
      old += x * x;
      made += y * y;
    }
  return {
    oldIsLateBy: best.lag,
    alignedDb: diff === 0 ? '-inf' : (10 * Math.log10(diff / old)).toFixed(1),
    level: (10 * Math.log10(made / old)).toFixed(2),
  };
}

async function compare() {
  const env = window.env;
  const { engine, model, beats, Tone } = env;
  const settings = { bpm: 97, level: 100, limiter: true, processing: {} };
  const context = Tone.getContext();
  const render = async (kind, project) => {
    localStorage.setItem('songboard.engine', kind);
    const player = new engine.ArrangementEngine(context, context.destination);
    const buffer = await player.render(structuredClone(project), settings, null, 48000);
    const notes = player.engineNotes;
    player.dispose();
    if (kind === 'next' && notes?.length) throw new Error(`fell back: ${notes.join(', ')}`);
    return [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()];
  };
  const rows = [];
  for (const [name, project] of Object.entries(await window.projects(env))) {
    try {
      const before = await render('classic', project);
      // Saved in beats, reopened as an old file would be: the same project must come back.
      const saved = JSON.parse(
        JSON.stringify({ arranger: beats.migrateToBeats(project, { bpm: settings.bpm }) })
      );
      const reopened = model.migrateArrangement(saved);
      const migrated = await render('classic', reopened);
      const next = await render('next', reopened);
      // Past the last clip the old export's filters are cut off by the browser and the
      // new one's ring out, so the figure up to there is given as well.
      const end = Math.round(
        Math.max(...project.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration))) * 48000
      );
      const clipped = (channels) => channels.map((c) => c.subarray(0, end));
      rows.push({
        name,
        // The old Comp and Heat nodes delay the signal; with the best delay taken out, what
        // is left is the difference in sound. `level`: new against old, RMS, dB.
        ...window.aligned(clipped(before), clipped(next)),
        migration: window.dbOf(before, migrated).db,
        engine: window.dbOf(before, next).db,
        upToLastClipEnd: window.dbOf(clipped(before), clipped(next)).db,
      });
    } catch (error) {
      rows.push({ name, error: String(error.stack || error) });
    }
  }
  return rows;
}

// Pre-master, one track at a time: where the two engines part company.
async function debug() {
  const env = window.env;
  const { engine, Tone } = env;
  const settings = { bpm: 97, level: 100, limiter: true, processing: {} };
  const context = Tone.getContext();
  const out = [];
  for (const [name, project] of Object.entries(await window.projects(env)))
    for (const [index, track] of project.tracks.entries()) {
      const both = [];
      for (const kind of ['classic', 'next']) {
        localStorage.setItem('songboard.engine', kind);
        const player = new engine.ArrangementEngine(context, context.destination);
        const buffer = await player.render(structuredClone(project), settings, track.id, 48000);
        both.push([buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()]);
        player.dispose();
      }
      const [a, b] = both;
      const first = a[0].findIndex((v, i) => Math.abs(v - b[0][i]) > 1e-5);
      const seconds = [];
      for (let s = 0; s * 48000 < a[0].length; s += 1) {
        const cut = (x) => x.map((c) => c.subarray(s * 48000, (s + 1) * 48000));
        seconds.push(window.dbOf(cut(a), cut(b)).db);
      }
      const at = Math.max(0, first - 2);
      let worst = [0, 0];
      a[0].forEach((v, i) => {
        if (Math.abs(v - b[0][i]) > worst[0]) worst = [Math.abs(v - b[0][i]), i];
      });
      out.push({
        worst: worst.join(' @ '),
        level: Math.max(...a[0].subarray(worst[1] - 200, worst[1] + 200)),
        name: `${name} [${index}]`,
        db: window.dbOf(a, b).db,
        perSecond: seconds.join(' '),
        first,
        old: Array.from(a[0].subarray(at, at + 6), (v) => v.toFixed(6)).join(' '),
        new: Array.from(b[0].subarray(at, at + 6), (v) => v.toFixed(6)).join(' '),
      });
    }
  return out;
}

async function live() {
  const env = window.env;
  const { engine, Tone } = env;
  localStorage.setItem('songboard.engine', 'next');
  const settings = { bpm: 97, level: 100, limiter: true, processing: {} };
  const context = Tone.getContext();
  const raw = context.rawContext;
  await raw.resume();
  const all = await window.projects(env);
  // One project holding everything the new engine plays.
  const project = {
    ...env.model.emptyArrangement(),
    tracks: Object.values(all).flatMap((p) => structuredClone(p.tracks)),
  };
  project.tracks.forEach((track) => track.clips.forEach((clip) => (clip.id = crypto.randomUUID())));
  project.tracks.forEach((track) => (track.id = crypto.randomUUID()));
  const player = new engine.ArrangementEngine(context, context.destination);
  if (!(await player.play(project, 0, settings))) throw new Error('did not play');
  if (player.engineNotes?.length) throw new Error(`fell back: ${player.engineNotes.join(', ')}`);
  const { host } = player.next.live;
  const start = Math.round(player.startedAt * raw.sampleRate - host.origin());
  const frames = 6 * raw.sampleRate;
  const captured = await host.capture(start, frames);
  const status = player.readEngineStatus();
  player.pause();
  const offline = await player.next.renderEngine(
    project,
    settings,
    'proof',
    0,
    frames,
    0,
    raw.sampleRate
  );
  player.dispose();
  return {
    sampleRate: raw.sampleRate,
    tracks: project.tracks.length,
    exportAgainstLive: window.dbOf([captured.left, captured.right], offline),
    peak: Math.max(...captured.left.subarray(0, 48000).map(Math.abs)),
    dropped: status.droppedFrames,
    late: status.lateCommands,
  };
}

async function gate(length) {
  const env = window.env;
  const { engine, Tone, model, effects, asset, idOf } = env;
  localStorage.setItem('songboard.engine', 'next');
  const settings = { bpm: 120, level: 100, limiter: true, processing: {} };
  const context = Tone.getContext();
  const raw = context.rawContext;
  await raw.resume();
  const project = { ...model.emptyArrangement(), tracks: [] };
  for (let t = 0; t < 16; t += 1) {
    const id = idOf(await asset(t + 10, { seconds: 30 }));
    const track = Object.assign(model.audioTrack(`t${t}`), {
      gain: 30,
      pan: (t % 5) / 2 - 1,
      effects: [effects.newEffect('eq'), effects.newEffect('echo')],
    });
    for (let start = 0; start < length; start += 30)
      track.clips.push(Object.assign(model.audioClip(id, 'c', 30, start), { sourceDuration: 30 }));
    project.tracks.push(track);
  }
  const player = new engine.ArrangementEngine(context, context.destination);
  const began = performance.now();
  if (!(await player.play(project, 0, settings))) throw new Error('did not play');
  const startup = performance.now() - began;
  if (player.engineNotes?.length) throw new Error(`fell back: ${player.engineNotes.join(', ')}`);
  const { host } = player.next.live;
  const meter = await import('/src/studio-next/engine/loadMeter.js');
  const stopClock = host.startFineClock();
  host.resetStats();
  const watch = meter.watchOutput(raw);
  const before = player.readEngineStatus();
  const meters = {};
  player.setMetering(true);
  let loudest = -Infinity;
  const clock = raw.currentTime;
  while (raw.currentTime - clock < length - 2) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    player.readMeters(meters);
    for (const reading of Object.values(meters)) loudest = Math.max(loudest, reading.peakDb);
  }
  const status = player.readEngineStatus();
  const output = watch.stop();
  stopClock?.();
  const position = player.position();
  player.dispose();
  const load = status.load;
  return {
    seconds: length,
    sampleRate: raw.sampleRate,
    startupMs: Math.round(startup),
    position,
    loudestTrackDb: loudest,
    fineClock: load?.fineClock,
    blocks: load?.blocks,
    blockMs: load && {
      mean: load.meanMs,
      p50: load.p50Ms,
      p95: load.p95Ms,
      p99: load.p99Ms,
      max: load.maxMs,
      budget: load.budgetMs,
    },
    overBudget: load?.overBudget,
    clockStepsAudioThread: load && { count: load.steps.length, lostMs: load.lostMs },
    clockStepsPage: { count: output.steps.length, lostMs: output.lostMs },
    droppedClipBlocks: status.droppedBlocks - before.droppedBlocks,
    droppedFrames: status.droppedFrames,
    lateCommands: status.lateCommands,
    queueFull: status.queueFull,
    pastBudget: status.pastBudget,
    audioMiB: status.audioBytes / 1048576,
    readError: status.readError,
    chromePlayback: status.playback,
  };
}

let failed = false;
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.log('page error:', error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') console.log('console:', message.text());
  });
  await page.route(`${origin}/__proof`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
      body: '<!doctype html><title>proof</title>',
    })
  );
  await page.goto(`${origin}/__proof`);
  await page.addScriptTag({
    type: 'module',
    content: `window.env = await (${setUp})(); window.projects = ${projects}; window.dbOf = ${dbOf}; window.aligned = ${aligned}; window.ready = true;`,
  });
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  if (mode === 'compare') console.log(JSON.stringify(await page.evaluate(compare), null, 1));
  else if (mode === 'debug') console.log(await page.evaluate(debug));
  else if (mode === 'live') console.log(JSON.stringify(await page.evaluate(live), null, 1));
  else console.log(JSON.stringify(await page.evaluate(gate, Number(seconds)), null, 1));
} catch (error) {
  failed = true;
  console.log(error);
} finally {
  console.log(`load average after: ${load()}`);
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
