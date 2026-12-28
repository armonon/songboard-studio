/* global document, window, AudioContext, OfflineAudioContext, AudioWorkletNode, WebAssembly -- functions passed to the page run there */
// Mix in the installed Chrome: playing and using it by hand, and the real audio worklets (the
// mix core's and the engine's) against their offline renders, sample for sample.
//   node src/studio-next/mix/tools/chrome.mjs
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { chromePath } from '../../mock/tools/browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const say = (line) => process.stdout.write(`${line}\n`);
const server = await createServer({
  configFile: false,
  root,
  plugins: [react()],
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  worker: { format: 'es' },
  optimizeDeps: { entries: ['src/studio-next/mix/index.html'] },
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath() || undefined,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(120000);
const problems = [];
page.on('pageerror', (e) => problems.push(String(e)));
page.on('console', (m) => {
  // "The engine did not start" or "could not render" means the screens fell back.
  const fell = m.type() === 'warning' && /engine/i.test(m.text());
  if ((m.type() === 'error' && !/404/.test(m.text())) || fell) problems.push(m.text());
});
const url = `${origin}/src/studio-next/mix/index.html`;
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
await page.goto(url, { waitUntil: 'networkidle' });
await page.waitForFunction(() => /\d LUFS/.test(document.body.textContent));

const button = (name) => page.getByRole('button', { name, exact: true });
const position = () => page.locator('.sb-position strong').textContent();
const meter = () =>
  page.getByRole('meter', { name: 'Loudness, Main beat' }).getAttribute('aria-valuenow');
const master = () => page.locator('.sb-strip-master small').textContent();
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  say(`${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`);
};

await page.getByRole('switch', { name: 'Loop' }).click(); // the song is short
await button('Play').click();
await page.waitForTimeout(3000);
let loudest = 0;
for (let i = 0; i < 20; i += 1) {
  loudest = Math.max(loudest, Number(await meter()));
  await page.waitForTimeout(100);
}
check('playing moves the position', (await position()) !== '1.1', `at ${await position()}`);
check('the beat meter moves', loudest > 40, `highest ${loudest}`);

const before = await master();
await page.getByRole('switch', { name: 'Mute Main beat' }).click();
await page.waitForFunction(
  (was) => document.querySelector('.sb-strip-master small').textContent !== was,
  before
);
check('mute changes the song loudness', true, `${before} to ${await master()}`);
await button('Undo').click();
await page.waitForFunction(
  (was) => document.querySelector('.sb-strip-master small').textContent === was,
  before
);
check('undo brings it back', true);

const level = page.getByRole('slider', { name: 'Level, Lead vocal' });
await level.focus();
await page.keyboard.press('ArrowDown');
await page.keyboard.press('ArrowDown');
check('arrow keys move a level', (await level.getAttribute('aria-valuenow')) === '-7');
await button('Undo').click();
check('two key presses undo as one', (await level.getAttribute('aria-valuenow')) === '-6');

await button('Add an effect to Lead vocal').click();
await page.getByRole('menuitem', { name: 'Reverb' }).click();
const reverbs = await page.locator('.sb-effect', { hasText: 'Reverb' }).count();
check('an effect can be added', reverbs === 2);
await button('Undo').click();

await button('Mix help').click();
await page.waitForSelector('.sb-changes');
const levels = () =>
  page
    .locator('.sb-levelfader')
    .evaluateAll((all) => all.map((f) => f.getAttribute('aria-valuenow')));
const changed = await levels();
await page.getByRole('switch', { name: 'Hear it before' }).click();
await page.getByRole('switch', { name: 'Hear it before' }).click();
await button('Change what it heard').click();
await page.getByRole('menuitem', { name: 'Sub bass' }).click();
await page.getByRole('menuitemradio', { name: 'other' }).click();
await page.waitForFunction(() => /Sub bass as other/.test(document.body.textContent));
check('what it heard can be corrected', true);
await button('Undo all').click();
const own = await levels();
check('Undo all gives back your own levels', own.join() === '-6,-9.5,-4,-7,-12,0', own.join());
check('Mix help had changed them', changed.join() !== own.join(), changed.join());
await button('Mix help').click();
await page.waitForSelector('.sb-changes');
await button('Keep').click();
check('Keep keeps them', (await levels()).join() !== own.join());
await button('Undo').click();
check('and one Undo takes them away', (await levels()).join() === own.join());

check('still playing', (await button('Pause').count()) === 1);
await button('Pause').click();

// The real worklet, in an offline context, against the offline render.
const worst = await page.evaluate(async () => {
  const base = '/src/studio-next';
  const [{ demoSession, demoSources, RATE }, { buildPlan }, { renderPlan }, fx, host, url] =
    await Promise.all([
      import(`${base}/mix/demoSong.js`),
      import(`${base}/mix/plan.js`),
      import(`${base}/mix/render.js`),
      import(`${base}/fx/fxModule.js`),
      import(`${base}/fx/fxHost.js`),
      import(`${base}/mix/mix.worklet.js?worker&url`),
    ]);
  const sources = demoSources(4);
  const bytes = await host.fetchFxBytes();
  const x = fx.instantiateFx(new WebAssembly.Module(bytes));
  const out = [];
  for (const finish of [null, { gainDb: 8, ceilingDb: -1 }]) {
    const plan = buildPlan(demoSession(), { finish });
    const file = renderPlan(x, RATE, sources, plan);
    const context = new OfflineAudioContext(2, file.l.length + RATE, RATE);
    await context.audioWorklet.addModule(url.default);
    const node = new AudioWorkletNode(context, 'sattari-mix', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { bytes },
    });
    await new Promise((resolve) => {
      node.port.onmessage = ({ data }) => data.type === 'ready' && resolve();
    });
    node.port.postMessage({ type: 'sources', sources });
    node.port.postMessage({ type: 'plan', plan });
    node.port.postMessage({ type: 'play', frame: 0 });
    await new Promise((resolve) => window.setTimeout(resolve, 500));
    node.connect(context.destination);
    const live = (await context.startRendering()).getChannelData(0);
    // Find where it starts (the effects' delay), then compare.
    let best = { error: Infinity, delay: -1 };
    for (let delay = 0; delay < 2000; delay += 1) {
      let error = 0;
      for (let i = 0; i < file.l.length && error <= best.error; i += 1) {
        error = Math.max(error, Math.abs(live[i + delay] - file.l[i]));
      }
      if (error < best.error) best = { error, delay };
    }
    out.push({ finish: Boolean(finish), ...best, seconds: file.l.length / RATE });
  }
  return out;
});
for (const w of worst) {
  check(
    `worklet equals render${w.finish ? ' through Finish' : ''}`,
    w.error < 1e-6,
    `worst difference ${w.error}, ${w.delay} samples later, ${w.seconds.toFixed(1)} s`
  );
}
// The engine's worklet playing live, against its offline render (which is what Export writes).
const engine = await page.evaluate(async () => {
  const base = '/src/studio-next';
  const [
    { demoSession, demoSources, RATE },
    { buildPlan },
    render,
    player,
    hostModule,
    protocol,
    effects,
  ] = await Promise.all([
    import(`${base}/mix/demoSong.js`),
    import(`${base}/mix/plan.js`),
    import(`${base}/mix/engineRender.js`),
    import(`${base}/engine/enginePlayer.js`),
    import(`${base}/engine/engineHost.js`),
    import(`${base}/engine/engineProtocol.js`),
    import(`${base}/mix/effects.js`),
  ]);
  const sources = demoSources(2);
  const bytes = await hostModule.fetchEngineBytes();
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const out = [];
  const finish8 = { gainDb: 8, ceilingDb: -1 };
  // With reverb and without: each Play starts the effects as new, as a render does.
  const dryOfReverb = demoSession();
  for (const track of dryOfReverb.tracks)
    track.chain = track.chain.filter((effect) => effect.fx !== 'reverb');
  // Auto Pitch on the voice, with the key as shellProject.js hands it to the plan.
  const tuned = { ...demoSession(), pitchKey: { tonic: 9, mode: 'minor' } };
  tuned.tracks[0].chain.unshift(effects.newEffect('autoPitch'));
  for (const [finish, session] of [
    [null, dryOfReverb],
    [finish8, dryOfReverb],
    [null, demoSession()],
    [null, tuned],
  ]) {
    const reverb = session.tracks.some((t) => t.chain.some((e) => e.fx === 'reverb'));
    const plan = buildPlan(session, { finish });
    const autoPitch = plan.tracks.some((t) => t.racks.some((r) => r.key.startsWith('autoPitch')));
    const file = await render.renderPlanEngine(bytes, RATE, sources, plan);
    let host;
    const failed = [];
    const live = await player.createEnginePlayer({
      sampleRate: RATE,
      onError: (error) => failed.push(String(error)),
      start: async () => {
        const context = new AudioContext({ sampleRate: RATE });
        host = await hostModule.createEngineHost(context, { tracks: protocol.LIMITS.tracks });
        host.node.connect(context.destination);
        return { context, host };
      },
    });
    await live.context.resume();
    live.load(sources);
    live.setPlan(plan);
    await live.idle();
    await wait(500);
    const taken = host.capture(host.mirror()[protocol.M.frame] + 4800, file.l.length + 2 * RATE);
    await wait(400);
    await live.play(0);
    const { left } = await taken;
    live.dispose();
    // Where the capture has the song: the first place the loud start of it lines up.
    let best = { error: Infinity, delay: -1 };
    for (let delay = 0; delay < 2 * RATE; delay += 1) {
      let error = 0;
      for (let i = 0; i < file.l.length && error <= best.error; i += 1) {
        error = Math.max(error, Math.abs(left[i + delay] - file.l[i]));
      }
      if (error < best.error) best = { error, delay };
    }
    let difference = 0;
    let level = 0;
    for (let i = 0; i < file.l.length; i += 1) {
      difference += (left[i + best.delay] - file.l[i]) ** 2;
      level += file.l[i] ** 2;
    }
    out.push({
      finish: Boolean(finish),
      reverb,
      autoPitch,
      error: best.error,
      db: 10 * Math.log10(difference / level),
      failed,
      seconds: file.l.length / RATE,
    });
  }
  return out;
});
for (const w of engine) {
  check(
    `engine live equals its offline render${w.finish ? ' through Finish' : ''}${w.reverb ? ' with reverb' : ''}${w.autoPitch ? ' and Auto Pitch' : ''}`,
    w.error < 1e-4 && w.failed.length === 0,
    `worst difference ${w.error.toExponential(1)}, ${w.db.toFixed(1)} dB, ${w.seconds.toFixed(1)} s ${w.failed.join()}`
  );
}
check('no page errors', problems.length === 0, problems.slice(0, 3).join(' | '));
say(`${results.filter(Boolean).length} of ${results.length} passed`);
await browser.close();
await server.close();
process.exitCode = results.every(Boolean) ? 0 : 1;
