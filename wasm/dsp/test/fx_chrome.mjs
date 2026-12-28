// The effects in Chrome: each one through the real AudioWorklet in an OfflineAudioContext and
// against the same module run directly in the page, the time a long render takes, and the bench
// page (every effect started and played, three screen sizes, names on every control).
// Start the development server first (npx vite --port 5317), then:
//   CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     node wasm/dsp/test/fx_chrome.mjs
// Headless: nothing is heard. The sound is generated.
import { loadavg } from 'node:os';
import { chromium } from 'playwright';

const base = process.env.FX_URL || 'http://localhost:5317';
const page = `${base}/src/studio-next/fx/bench.html`;
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--autoplay-policy=no-user-gesture-required'],
});
let failed = 0;
const fail = (text) => {
  failed += 1;
  console.log(`FAIL: ${text}`);
};

try {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  tab.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await tab.goto(page);
  await tab.waitForSelector('#controls > *');
  console.log(
    `Chrome ${browser.version()}. Load average ${loadavg()
      .map((n) => n.toFixed(2))
      .join(' ')}.\n`
  );

  const rows = await tab.evaluate(async () => {
    const at = '/src/studio-next/fx/';
    const { createFxNode, fetchFxBytes } = await import(`${at}fxHost.js`);
    const { instantiateFx, presetValues } = await import(`${at}fxModule.js`);
    const { default: catalog } = await import(`${at}catalog.json?import`);
    const x = instantiateFx(new WebAssembly.Module(await fetchFxBytes()));
    const RATE = 48000;
    const noise = (frames) => {
      let seed = 3;
      return Float32Array.from({ length: frames }, (_, i) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (
          0.4 * Math.sin((2 * Math.PI * 220 * i) / RATE) * (i % 12000 < 9000 ? 1 : 0) +
          0.05 * (seed / 2 ** 31 - 1)
        );
      });
    };
    const offline = async (info, preset, input) => {
      const context = new OfflineAudioContext(2, input.length, RATE);
      const buffer = context.createBuffer(2, input.length, RATE);
      buffer.copyToChannel(input, 0);
      buffer.copyToChannel(input, 1);
      const fx = await createFxNode(context, info, {
        preset,
        transport: { bpm: 100, beat: 0, playing: true },
      });
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(fx.node).connect(context.destination);
      source.start();
      const before = performance.now();
      const out = await context.startRendering();
      return { out, ms: performance.now() - before, latency: fx.latency };
    };
    const direct = (info, preset, input) => {
      const fx = x.sat_rack_create(info.type);
      presetValues(info, preset).forEach((v, id) => x.sat_rack_set_param(fx, id, v));
      x.sat_rack_set_transport(fx, 100, 0, 1);
      x.sat_rack_prepare(fx, RATE, 128);
      const p = [0, 1, 2, 3].map(() => x.malloc(512));
      const out = [new Float32Array(input.length), new Float32Array(input.length)];
      for (let start = 0; start < input.length; start += 128) {
        const heap = new Float32Array(x.memory.buffer);
        heap.set(input.subarray(start, start + 128), p[0] >> 2);
        heap.set(input.subarray(start, start + 128), p[1] >> 2);
        x.sat_rack_process(fx, p[0], p[1], p[2], p[3], 128);
        out[0].set(heap.subarray(p[2] >> 2, (p[2] >> 2) + 128), start);
        out[1].set(heap.subarray(p[3] >> 2, (p[3] >> 2) + 128), start);
      }
      x.sat_rack_destroy(fx);
      p.forEach((q) => x.free(q));
      return out;
    };
    const short = noise(RATE * 4);
    const long = noise(RATE * 60);
    const result = [];
    for (const info of catalog) {
      const preset = info.presets.at(-1)?.name;
      const { out, latency } = await offline(info, preset, short);
      const want = direct(info, preset, short);
      let largest = 0;
      let loudest = 0;
      for (let c = 0; c < 2; c += 1) {
        const got = out.getChannelData(c);
        for (let i = 0; i < got.length; i += 1) {
          largest = Math.max(largest, Math.abs(got[i] - want[c][i]));
          loudest = Math.max(loudest, Math.abs(got[i]));
        }
      }
      const times = [];
      for (let pass = 0; pass < 3; pass += 1) times.push((await offline(info, preset, long)).ms);
      result.push({
        name: info.name,
        preset: preset || 'defaults',
        latency,
        largest,
        loudest,
        perBlock: (Math.min(...times) * 1000) / (long.length / 128),
      });
    }
    return result;
  });

  console.log(
    '| Effect | Preset | Delay, samples | Worklet against module, largest sample difference | µs per block, 60 s offline render |'
  );
  console.log('|---|---|---|---|---|');
  for (const r of rows) {
    console.log(
      `| ${r.name} | ${r.preset} | ${r.latency} | ${r.largest.toExponential(1)} | ${r.perBlock.toFixed(1)} |`
    );
    if (r.largest > 1e-6 || r.loudest === 0) fail(`${r.name}: worklet output`);
  }

  // The page itself: each effect chosen and playing.
  await tab.click('#play');
  const names = await tab.$$eval('#effect option', (o) => o.map((e) => e.value));
  for (const value of names) {
    await tab.selectOption('#effect', value);
    await tab
      .waitForSelector('#readings dt', { timeout: 10000 })
      .catch(() => fail(`${value}: no readings`));
    const status = await tab.textContent('#status');
    if (status !== 'Playing') fail(`${value}: status "${status}"`);
  }
  await tab.click('#bypass');
  if ((await tab.getAttribute('#bypass', 'aria-pressed')) !== 'true') fail('bypass state');
  console.log(`\nPage: ${names.length} effects chosen while playing.`);

  for (const [width, height] of [
    [1440, 900],
    [1024, 640],
    [390, 844],
  ]) {
    await tab.setViewportSize({ width, height });
    await tab.selectOption('#effect', 'eq');
    await tab.waitForSelector('#curve:not([hidden])');
    const found = await tab.evaluate(() => {
      const controls = [...document.querySelectorAll('select, input, button')].filter(
        (e) => e.offsetParent
      );
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        controls: controls.length,
        unnamed: controls.filter(
          (e) => !(e.labels?.length || e.getAttribute('aria-label') || e.textContent.trim())
        ).length,
        smallest: Math.min(
          ...controls.filter((e) => e.type !== 'range').map((e) => e.getBoundingClientRect().height)
        ),
      };
    });
    console.log(
      `${width}x${height}: ${found.controls} controls, ${found.unnamed} without a name, sideways overflow ${found.overflow} px, smallest button or list ${found.smallest.toFixed(0)} px`
    );
    if (found.unnamed || found.overflow > 0) fail(`${width}x${height}`);
    if (process.env.FX_SHOTS)
      await tab.screenshot({ path: `${process.env.FX_SHOTS}/fx-${width}.png` });
  }

  await tab.focus('#effect');
  const reached = new Set();
  for (let i = 0; i < 40; i += 1) {
    await tab.keyboard.press('Tab');
    reached.add(
      await tab.evaluate(
        () => document.activeElement.getAttribute('aria-label') || document.activeElement.id
      )
    );
  }
  console.log(`Keyboard: ${reached.size} different controls reached with Tab.`);
  if (errors.length) fail(`page errors: ${errors.join('; ')}`);
} finally {
  await browser.close();
}
console.log(failed ? `\nFAIL (${failed})` : '\nPASS');
process.exit(failed ? 1 : 0);
