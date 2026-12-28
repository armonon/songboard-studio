// The two effects modules: the same functions, the same effects but for the amp model, and
// the amp model working in WebAssembly, where a bad file must come back as a sentence. The
// model here is a tiny network with made-up weights: it models nothing, and nothing was
// listened to.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import catalog from '../fx/catalog.json';
import { instantiateFx, readCatalog } from '../fx/fxModule.js';
import { ModelFileError, checkModel, readModelText } from './modelFile.js';
import modelCatalog from './modelCatalog.json';
import { MODEL_TYPE, bytesFor, needsModels } from './modelModule.js';

const moduleOf = (name) => new WebAssembly.Module(readFileSync(`src/studio-next/fx/${name}`));
const base = moduleOf('sattari-fx.wasm');
const models = moduleOf('sattari-fx-models.wasm');
const functions = (m) =>
  WebAssembly.Module.exports(m)
    .filter((e) => e.kind === 'function' && e.name.startsWith('sat_'))
    .map((e) => e.name)
    .sort();

// The smallest network the code plays: one layer of three cells. 70 weights.
const tiny = (count = 70) => {
  let seed = 5;
  const next = () =>
    ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) / 2;
  return JSON.stringify({
    version: '0.5.4',
    architecture: 'LSTM',
    config: { input_size: 1, hidden_size: 3, num_layers: 1 },
    sample_rate: 48000,
    weights: Array.from({ length: count }, next),
  });
};

describe('the two effects modules', () => {
  it('have the same functions', () => {
    expect(functions(base)).toEqual(functions(models));
    expect(functions(base)).toContain('sat_model_refresh');
  });

  it('have the same effects, and only the larger one has the amp model', () => {
    const small = readCatalog(instantiateFx(base));
    const large = readCatalog(instantiateFx(models));
    expect(small).toEqual(catalog);
    expect(large.filter((t) => t.type !== MODEL_TYPE)).toEqual(catalog);
    expect(large.filter((t) => t.type === MODEL_TYPE)).toEqual(modelCatalog);
    expect(MODEL_TYPE).toBe(22);
    expect(instantiateFx(base).sat_rack_create(MODEL_TYPE)).toBe(0);
  });

  it('the small one says plainly that it cannot play a model', () => {
    expect(() => checkModel(instantiateFx(base), readModelText(tiny()), 48000)).toThrow(
      'Amp models are not part of this build.'
    );
  });

  it('the larger one is asked for only by a plan that holds an amp model', async () => {
    const without = { tracks: [{ racks: [{ type: 20 }, { type: 21 }] }] };
    const withOne = { tracks: [{ racks: [] }, { racks: [{ type: 20 }, { type: MODEL_TYPE }] }] };
    expect([
      needsModels(without),
      needsModels(withOne),
      needsModels([{ type: MODEL_TYPE }]),
    ]).toEqual([false, true, true]);
    let fetched = 0;
    const get = async () => {
      fetched += 1;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    };
    const small = new ArrayBuffer(4);
    expect(await bytesFor(without, { base: async () => small, get })).toBe(small);
    expect(fetched).toBe(0);
    expect((await bytesFor(withOne, { base: async () => small, get })).byteLength).toBe(8);
    await bytesFor(withOne, { base: async () => small, get });
    expect(fetched).toBe(1);
  });
});

describe('an amp model in WebAssembly', () => {
  it('builds, reports what it needs, and plays sound that is not the input', () => {
    const x = instantiateFx(models);
    const parts = readModelText(tiny());
    const facts = checkModel(x, parts, 48000);
    expect(facts).toMatchObject({ modelRate: 48000, suitsRate: true, weights: 70 });
    expect(facts.warmSamples).toBeGreaterThan(0);

    // Through the rack, as the engine would: built again, given to effect 22, 0.2 s of a tone.
    const put = (bytes) => {
      const at = x.malloc(bytes.length + 8);
      new Uint8Array(x.memory.buffer).set(bytes, at);
      return at;
    };
    const head = new TextEncoder().encode(parts.head);
    const weights = new Uint8Array(parts.weights.buffer);
    const message = x.malloc(320);
    const model = x.sat_model_build(
      put(head),
      head.length,
      put(weights),
      70,
      48000,
      1,
      message,
      320
    );
    expect(model).not.toBe(0);
    const fx = x.sat_rack_create(MODEL_TYPE);
    x.sat_rack_prepare(fx, 48000, 128);
    expect(x.sat_rack_set_model(fx, model)).toBe(1);
    const [inAt, l, r] = [0, 0, 0].map(() => x.malloc(128 * 4));
    const out = [];
    const input = [];
    for (let block = 0; block < 75; block += 1) {
      const tone = Float32Array.from(
        { length: 128 },
        (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * (block * 128 + i)) / 48000)
      );
      new Float32Array(x.memory.buffer, inAt, 128).set(tone);
      x.sat_rack_process(fx, inAt, inAt, l, r, 128);
      out.push(...new Float32Array(x.memory.buffer, l, 128));
      input.push(...tone);
    }
    expect(out.every(Number.isFinite)).toBe(true);
    expect(out.some((v) => Math.abs(v) > 1e-6)).toBe(true);
    // 32 samples late, and not simply the input.
    expect(out.slice(32).some((v, i) => Math.abs(v - input[i]) > 1e-4)).toBe(true);
    expect(x.sat_rack_get(fx, 0)).toBe(1);
    // A reset uses the spare; a new one can be asked for.
    x.sat_rack_reset(fx);
    expect(x.sat_rack_get(fx, 5)).toBe(1);
    expect(x.sat_model_refresh(model, message, 320)).toBe(1);
  });

  it.each([
    [
      'one weight too few',
      tiny(69),
      'This amp model file is damaged: it has 69 weights where its description needs 70.',
    ],
    [
      'one weight too many',
      tiny(71),
      'This amp model file is damaged: it has 71 weights where its description needs 70.',
    ],
    [
      'a kind it does not know',
      tiny().replace('"LSTM"', '"Transformer"'),
      'This kind of amp model is not supported (Transformer).',
    ],
    [
      'a version from before it',
      tiny().replace('0.5.4', '0.1.0'),
      'This amp model was made for a version this app cannot play (0.1.0).',
    ],
    [
      'a description with nothing in it',
      tiny().replace(/"config":\{[^}]*\}/, '"config":{}'),
      'This amp model file is damaged: its description does not add up.',
    ],
  ])('refuses %s with a sentence, and goes on working', (_, text, sentence) => {
    const x = instantiateFx(models);
    let said = null;
    try {
      checkModel(x, readModelText(text), 48000);
    } catch (error) {
      expect(error).toBeInstanceOf(ModelFileError);
      said = error.message;
    }
    expect(said).toBe(sentence);
    // The same copy of the module still builds a good one afterwards.
    expect(checkModel(x, readModelText(tiny()), 48000).weights).toBe(70);
  });
});
