// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import catalog from './catalog.json';
import { eqResponse } from './eqResponse.js';
import { instantiateFx, presetValues, readCatalog } from './fxModule.js';

const bytes = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'sattari-fx.wasm'));
const x = instantiateFx(new WebAssembly.Module(bytes));
const RATE = 48000;

/** The module run directly: the reference for the worklet and the EQ curve. */
function render(type, values, left, right = left) {
  const fx = x.sat_rack_create(type);
  values.forEach((value, id) => x.sat_rack_set_param(fx, id, value));
  x.sat_rack_prepare(fx, RATE, 128);
  const at = [0, 1, 2, 3].map(() => x.malloc(128 * 4));
  const outL = new Float32Array(left.length);
  const outR = new Float32Array(left.length);
  for (let start = 0; start < left.length; start += 128) {
    const heap = new Float32Array(x.memory.buffer);
    heap.set(left.subarray(start, start + 128), at[0] >> 2);
    heap.set(right.subarray(start, start + 128), at[1] >> 2);
    x.sat_rack_process(fx, at[0], at[1], at[2], at[3], 128);
    outL.set(heap.subarray(at[2] >> 2, (at[2] >> 2) + 128), start);
    outR.set(heap.subarray(at[3] >> 2, (at[3] >> 2) + 128), start);
  }
  x.sat_rack_destroy(fx);
  at.forEach((p) => x.free(p));
  return [outL, outR];
}

const tone = (frames) =>
  Float32Array.from({ length: frames }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE));
const byId = (id) => catalog.find((t) => t.id === id);

describe('effect catalogue', () => {
  it('is what the module reports (run wasm/dsp/test/fx_catalog.mjs after a rebuild)', () => {
    expect(catalog).toEqual(readCatalog(x));
    expect(catalog).toHaveLength(16);
  });

  it('has presets that name real controls and stay inside their ranges', () => {
    for (const info of catalog) {
      for (const preset of info.presets) {
        presetValues(info, preset.name).forEach((value, i) => {
          expect(
            value,
            `${info.name}, ${preset.name}, ${info.params[i].id}`
          ).toBeGreaterThanOrEqual(info.params[i].min - 1e-6);
          expect(value, `${info.name}, ${preset.name}, ${info.params[i].id}`).toBeLessThanOrEqual(
            info.params[i].max + 1e-6
          );
        });
      }
    }
    expect(() => presetValues(byId('eq'), 'No such')).toThrow();
  });
});

describe('EQ curve', () => {
  const eq = byId('eq');
  const settings = [
    ...eq.presets.map((p) => p.name),
    {
      hpf: 200,
      lpf: 9000,
      lowShelfGain: 9,
      g1: -12,
      q1: 4,
      g2: 7,
      g3: -5,
      highShelfGain: -8,
      output: 3,
    },
  ];
  it.each(settings.map((s, i) => [typeof s === 'string' ? s : `custom ${i}`, s]))(
    'matches the module within 0.05 dB: %s',
    (_, setting) => {
      const values =
        typeof setting === 'string'
          ? presetValues(eq, setting)
          : eq.params.map((p) => setting[p.id] ?? p.def);
      // Dynamic bands move with the level; the curve shows them at full gain.
      eq.params.forEach((p, i) => {
        if (/^d[123]$/.test(p.id)) values[i] = 0;
      });
      const impulse = new Float32Array(32768);
      impulse[0] = 0.5;
      const [out] = render(eq.type, values, impulse);
      const hz = [30, 100, 280, 1000, 3000, 6000, 12000, 18000];
      const curve = eqResponse(
        Object.fromEntries(eq.params.map((p, i) => [p.id, values[i]])),
        hz,
        RATE
      );
      hz.forEach((f, k) => {
        let re = 0;
        let im = 0;
        for (let n = 0; n < out.length; n += 1) {
          re += out[n] * Math.cos((2 * Math.PI * f * n) / RATE);
          im -= out[n] * Math.sin((2 * Math.PI * f * n) / RATE);
        }
        const measured = 20 * Math.log10(Math.hypot(re, im) / 0.5);
        if (measured > -60) expect(Math.abs(measured - curve[k]), `${f} Hz`).toBeLessThan(0.05);
      });
    }
  );
});

describe('effect worklet', () => {
  let Processor;
  const posted = [];
  beforeAll(async () => {
    vi.stubGlobal('sampleRate', RATE);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        constructor() {
          this.port = { postMessage: (m) => posted.push(structuredClone(m)) };
        }
      }
    );
    vi.stubGlobal('registerProcessor', (_, made) => {
      Processor = made;
    });
    await import('./fx.worklet.js');
  });
  afterAll(() => vi.unstubAllGlobals());

  const run = (processor, input, frames) => {
    const outL = new Float32Array(frames);
    const outR = new Float32Array(frames);
    for (let at = 0; at < frames; at += 128) {
      const output = [new Float32Array(128), new Float32Array(128)];
      processor.process([input ? [input.subarray(at, at + 128)] : []], [output]);
      outL.set(output[0], at);
      outR.set(output[1], at);
    }
    return [outL, outR];
  };

  it.each(catalog.map((t) => [t.name, t]))('%s gives the module’s own output', (_, info) => {
    posted.length = 0;
    const values = presetValues(info, info.presets.at(-1)?.name);
    const processor = new Processor({ processorOptions: { bytes, type: info.type, values } });
    const input = tone(9600);
    const [l, r] = run(processor, input, input.length);
    const [wantL, wantR] = render(info.type, values, input);
    expect(l).toEqual(wantL);
    expect(r).toEqual(wantR);
    expect(posted[0].type).toBe('ready');
    expect(posted.filter((m) => m.type === 'state').length).toBeGreaterThan(2);
  });

  it('takes changes, rings out with nothing connected, and reports a failure', () => {
    const echo = byId('echo');
    const processor = new Processor({
      processorOptions: {
        bytes,
        type: echo.type,
        values: presetValues(echo),
        transport: { bpm: 120, beat: 0, playing: true },
      },
    });
    const input = tone(12800);
    run(processor, input, input.length);
    const [tail] = run(processor, null, 12800);
    expect(Math.max(...tail.map(Math.abs))).toBeGreaterThan(0.01);
    processor.receive({ type: 'reset' });
    const [quiet] = run(processor, null, 12800);
    expect(Math.max(...quiet.map(Math.abs))).toBe(0);
    processor.receive({ type: 'bypass', on: true });
    processor.receive({ type: 'param', id: 0, value: 1 });
    run(processor, input, input.length);
    const [through] = run(processor, input, input.length);
    expect(through).toEqual(input);
    posted.length = 0;
    new Processor({ processorOptions: { bytes, type: 99 } });
    expect(posted[0].type).toBe('error');
  });
});
