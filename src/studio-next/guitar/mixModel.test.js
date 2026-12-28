// A player's own amp model in Mix and in export: the same samples from both, the model kept
// out of the audio thread's way while sound runs, and the built-in amp where a model cannot
// play. The mix worklet is run here as the browser runs it, one block at a time, with its
// messages between blocks. The models are tiny networks with made-up weights and the guitar
// is generated plucked strings: nothing here models an amp, and nothing was listened to.
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { instantiateFx } from '../fx/fxModule.js';
import { RATE, guitar } from '../mix/demoSong.js';
import { BLOCK, modelData } from '../mix/mixCore.js';
import { buildPlan } from '../mix/plan.js';
import { renderPlan } from '../mix/render.js';
import { createPlayer } from '../mix/sound.js';
import { fakeIndexedDB } from '../shell/fakeIndexedDB.js';
import { GUITAR_EFFECTS } from './guitarEffects.js';
import { ModelFileError, readModelText } from './modelFile.js';
import { modelIds, modelsHere, sessionModelIds, withoutModels } from './modelPlay.js';
import { createModelBank, quickEnough } from './modelStore.js';

const bytesOf = (name) => readFileSync(`src/studio-next/fx/${name}`);
const small = bytesOf('sattari-fx.wasm');
const large = bytesOf('sattari-fx-models.wasm');

// One layer of three cells, 70 weights; `seed` makes another model of the same shape.
const tiny = (seed) => {
  let at = seed;
  const next = () => ((at = (Math.imul(at, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * 2;
  return JSON.stringify({
    version: '0.5.4',
    architecture: 'LSTM',
    config: { input_size: 1, hidden_size: 3, num_layers: 1 },
    sample_rate: 48000,
    metadata: { loudness: -17.5 },
    weights: Array.from({ length: 70 }, next),
  });
};
const given = (seed, quick) => {
  const { head, weights } = readModelText(tiny(seed));
  return { head, weights, quick };
};

const FRAMES = RATE * 2;
const sources = { g: { l: guitar(FRAMES, 120), r: guitar(FRAMES, 120) } };
const session = (values) => ({
  tempo: 120,
  master: { level: 0 },
  tracks: [
    {
      id: 'g',
      level: 0,
      pan: 0,
      mute: false,
      solo: false,
      chain: [{ id: 'a', fx: 'amp', on: true, values: { ...GUITAR_EFFECTS.amp.start, ...values } }],
    },
  ],
});
const planWith = (id) => buildPlan(session(id ? { model: { id, name: id } } : {}));

/** The mix worklet outside a browser: its class, and a way to run it block by block. */
let Processor;
beforeAll(async () => {
  globalThis.sampleRate = RATE;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.sent = [];
      this.port = { postMessage: (message) => this.sent.push(message), onmessage: null };
    }
  };
  globalThis.registerProcessor = (_, made) => {
    Processor = made;
  };
  await import('../mix/mix.worklet.js');
});

function worklet(bytes) {
  const made = new Processor({ processorOptions: { bytes } });
  const tell = (data) => made.port.onmessage({ data });
  const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const heard = [];
  const run = (blocks) => {
    for (let i = 0; i < blocks; i += 1) {
      out[0].fill(0);
      made.process([], [out]);
      heard.push(...out[0]);
    }
  };
  tell({ type: 'sources', sources });
  return { made, tell, run, heard, take: () => heard.splice(0) };
}

/** What an export renders for this plan, with the effects' delay left in, as the mix plays it. */
function exported(bytes, plan, blocks) {
  const x = instantiateFx(new WebAssembly.Module(bytes));
  const { l } = renderPlan(x, RATE, sources, plan, { frames: blocks * BLOCK });
  return l;
}
/** `heard` is late by the effects' delay; `l` is not. Compares what both hold. */
function same(heard, l, delay) {
  let worst = 0;
  for (let i = delay; i < heard.length; i += 1) {
    worst = Math.max(worst, Math.abs(heard[i] - l[i - delay]));
  }
  return worst;
}
const loud = (v) => Math.sqrt(v.reduce((s, q) => s + q * q, 0) / v.length);

const DELAY = 32; // the amp model's, and the built-in amp's is in the catalogue
const BLOCKS = 300; // 0.8 s

describe('an amp model in Mix and in export', () => {
  beforeAll(() => {
    modelData.set('A', given(5, true));
    modelData.set('B', given(9, true));
    modelData.set('slow', given(13, false));
  });

  it('the plan names the model, and what plays where it cannot', () => {
    const plan = planWith('A');
    const [rack] = plan.tracks[0].racks;
    expect(rack).toMatchObject({ key: 'a:amp', type: 22, model: 'A', or: { type: 20 } });
    expect(modelIds(plan)).toEqual(['A']);
    expect(sessionModelIds(session({ model: { id: 'A', name: 'x' } }))).toEqual(['A']);
    expect(sessionModelIds(session({}))).toEqual([]);
    expect(withoutModels(plan).tracks[0].racks).toEqual(planWith(null).tracks[0].racks);
  });

  it('Mix plays the samples an export holds, and again after a stop', () => {
    const plan = planWith('A');
    const want = exported(large, plan, BLOCKS);
    const mix = worklet(large);
    mix.tell({ type: 'plan', plan });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(BLOCKS);
    const first = mix.take();
    expect(loud(first)).toBeGreaterThan(1e-4);
    expect(same(first, want, DELAY)).toBe(0);
    // Not the built-in amp, and not the guitar untouched.
    expect(same(first, exported(large, planWith(null), BLOCKS), DELAY)).toBeGreaterThan(1e-4);

    for (let round = 0; round < 3; round += 1) {
      mix.tell({ type: 'stop' });
      mix.tell({ type: 'play', frame: 0 });
      mix.run(BLOCKS);
      expect(same(mix.take(), want, DELAY)).toBe(0);
    }
  });

  it('a model that is slow to build waits for the stop, and the sound goes on unchanged', () => {
    const before = planWith('A');
    const after = planWith('slow');
    const mix = worklet(large);
    mix.tell({ type: 'plan', plan: before });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(100);
    mix.tell({ type: 'plan', plan: after });
    expect(mix.made.core.held).toBe(true);
    mix.run(200);
    // Exactly what plays with no change made.
    expect(same(mix.take(), exported(large, before, BLOCKS), DELAY)).toBe(0);

    mix.tell({ type: 'stop' });
    expect(mix.made.core.held).toBe(false);
    mix.tell({ type: 'play', frame: 0 });
    mix.run(BLOCKS);
    expect(same(mix.take(), exported(large, after, BLOCKS), DELAY)).toBe(0);
  });

  it('a model that is quick to build goes in while playing, with no jump, and is settled on stop', () => {
    const mix = worklet(large);
    mix.tell({ type: 'plan', plan: planWith('A') });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(100);
    mix.tell({ type: 'plan', plan: planWith('B') });
    expect(mix.made.core.held).toBe(false);
    mix.run(300);
    const live = mix.take();
    const old = exported(large, planWith('A'), 400);
    const next = exported(large, planWith('B'), 400);
    // The old model while the new one warms up on the live sound (this kind asks for half a
    // second), then the new one.
    const changed = 100 * BLOCK;
    expect(same(live.slice(0, changed + 20000), old, DELAY)).toBe(0);
    expect(same(live.slice(0, changed + 30000), old, DELAY)).toBeGreaterThan(1e-5);
    // No step larger than the two sounds have themselves.
    const step = (v) => v.reduce((m, q, i) => (i ? Math.max(m, Math.abs(q - v[i - 1])) : 0), 0);
    expect(step(live)).toBeLessThanOrEqual(1.5 * Math.max(step(old), step(next)));

    mix.tell({ type: 'stop' });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(BLOCKS);
    expect(same(mix.take(), next, DELAY)).toBe(0);
  });

  it('the amp is not swapped for a model while playing; from the next Play it is', () => {
    const mix = worklet(large);
    mix.tell({ type: 'plan', plan: planWith(null) });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(100);
    mix.tell({ type: 'plan', plan: planWith('A') });
    expect(mix.made.core.held).toBe(true);
    mix.run(200);
    const amp = exported(large, planWith(null), BLOCKS);
    expect(loud(amp)).toBeGreaterThan(1e-4);
    const delay = mix.made.core.latency();
    expect(same(mix.take(), amp, delay)).toBe(0);
    mix.tell({ type: 'stop' });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(BLOCKS);
    expect(same(mix.take(), exported(large, planWith('A'), BLOCKS), DELAY)).toBe(0);
  });

  it('the built-in amp plays where the model cannot: no model code, or no file on this device', () => {
    const amp = exported(small, planWith(null), BLOCKS);
    // The small effects file.
    expect(same(Array.from(exported(small, planWith('A'), BLOCKS)), amp, 0)).toBe(0);
    const mix = worklet(small);
    mix.tell({ type: 'plan', plan: planWith('A') });
    mix.tell({ type: 'play', frame: 0 });
    mix.run(BLOCKS);
    expect(same(mix.take(), amp, mix.made.core.latency())).toBe(0);
    // The larger file, and a model nobody handed over.
    expect(same(Array.from(exported(large, planWith('gone'), BLOCKS)), amp, 0)).toBe(0);
  });

  it('a mix that is replaced stops for good', () => {
    const mix = worklet(large);
    mix.tell({ type: 'plan', plan: planWith('A') });
    expect(mix.made.process([], [[new Float32Array(BLOCK), new Float32Array(BLOCK)]])).toBe(true);
    mix.tell({ type: 'close' });
    expect(mix.made.process([], [[new Float32Array(BLOCK), new Float32Array(BLOCK)]])).toBe(false);
  });
});

describe('amp models kept on this device', () => {
  const copy = async () => instantiateFx(new WebAssembly.Module(large));
  const file = (text, name = 'My amp.nam') => ({ name, size: text.length, text: async () => text });

  it('a picked file is checked, measured, kept, and found again by what it holds', async () => {
    const indexedDB = fakeIndexedDB();
    const bank = createModelBank({ indexedDB, copy });
    let told = 0;
    bank.watch(() => (told += 1));
    const model = await bank.add(file(tiny(5)), RATE);
    expect(model.name).toBe('My amp');
    expect(model.id).toMatch(/^[0-9a-f]{32}$/);
    expect(model.about).toMatchObject({
      kind: 'LSTM',
      weights: 70,
      loudness: -17.5,
      suitsRate: true,
    });
    expect(model.buildMs).toBeGreaterThan(0);
    expect(told).toBe(1);
    expect(bank.peek(model.id)).toBe(model);
    // The same file again is the same model; another file is another.
    expect((await bank.add(file(tiny(5), 'copy.nam'), RATE)).id).toBe(model.id);
    expect((await bank.add(file(tiny(9)), RATE)).id).not.toBe(model.id);

    // Another visit to the page: found in the database.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const later = createModelBank({ indexedDB, copy });
    expect(later.peek(model.id)).toBeUndefined();
    const found = await later.get(model.id);
    expect(found.head).toBe(model.head);
    expect(Array.from(found.weights)).toEqual(Array.from(model.weights));
    // One that was never here.
    expect(await later.get('nowhere')).toBeNull();
    expect(later.peek('nowhere')).toBeNull();
    expect(Object.keys(await modelsHere([model.id, 'nowhere'], later, RATE))).toEqual([model.id]);
  });

  it('a bad file is refused with a sentence and is not kept', async () => {
    const bank = createModelBank({ indexedDB: fakeIndexedDB(), copy });
    const short = tiny(5).replace(/,[^,\]]*\]/, ']');
    await expect(bank.add(file(short), RATE)).rejects.toThrow(ModelFileError);
    await expect(bank.add(file(short), RATE)).rejects.toThrow(
      'This amp model file is damaged: it has 69 weights where its description needs 70.'
    );
    await expect(bank.add(file('hello'), RATE)).rejects.toThrow('could not be read');
  });

  it('only a build under a quarter of a block counts as quick', () => {
    expect(quickEnough({ buildMs: 0.5 }, 48000)).toBe(true);
    expect(quickEnough({ buildMs: 0.7 }, 48000)).toBe(false);
    expect(quickEnough({ buildMs: 17 }, 48000)).toBe(false);
  });
});

describe('a model added while the engine plays', () => {
  const fake = (log, name, options) =>
    Object.fromEntries(
      ['load', 'setPlan', 'play', 'stop', 'loop', 'dispose'].map((call) => [
        call,
        (arg) => {
          log.push([name, call, arg]);
          if (call === 'play') options.onState({ playing: true, frame: 0 });
        },
      ])
    );

  it('the built-in amp stands in, and the move to the mix core waits for the stop', async () => {
    const log = [];
    const states = [];
    const player = await createPlayer(
      { sampleRate: RATE, onState: (s) => states.push(s) },
      {
        engine: async (options) => fake(log, 'engine', options),
        core: async (options) => fake(log, 'core', options),
      }
    );
    player.setPlan(planWith(null));
    await player.play(0);
    const withModel = planWith('A');
    player.setPlan(withModel);
    expect(player.kind).toBe('engine');
    expect(log.at(-1)).toEqual(['engine', 'setPlan', withoutModels(withModel)]);
    expect(log.some(([, call]) => call === 'stop')).toBe(false);

    player.stop();
    await player.play(0);
    expect(player.kind).toBe('core');
    expect(log.filter(([name]) => name === 'core').map(([, call, arg]) => [call, arg])).toEqual([
      ['setPlan', withModel],
      ['loop', false],
      ['play', 0],
    ]);
    expect(states.at(0)).toMatchObject({ playing: true, held: false });
  });
});
