// Amp models (effect 22) in the engine's players: the second engine file, the restart from it,
// and monitoring a take through a model. The model is a tiny network with made-up weights (as
// guitar/modelModule.test.js): it models nothing. Sound is generated; nothing was listened to.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { createEnginePlayer } from './enginePlayer.js';
import { createEngineRecorder } from './engineRecorder.js';
import { LIMITS, M, RACK } from './engineProtocol.js';

const SR = 48000;
const plain = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
const larger = readFileSync(new URL('./sattari-engine-models.wasm', import.meta.url));

const tiny = () => {
  let seed = 5;
  const next = () =>
    ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) / 2;
  return {
    head: JSON.stringify({
      version: '0.5.4',
      architecture: 'LSTM',
      config: { input_size: 1, hidden_size: 3, num_layers: 1 },
      sample_rate: SR,
      weights: [],
    }),
    weights: Float32Array.from({ length: 70 }, next),
  };
};
const bank = async (ids) => Object.fromEntries(ids.map((id) => [id, tiny()]));

const tone = (seconds) =>
  Float32Array.from(
    { length: seconds * SR },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR)
  );
const audio = () => ({ g: { l: tone(2), r: tone(2) } });
const amp = { type: RACK.amp, params: {} };
const planOf = (...racks) => ({
  bpm: 120,
  masterDb: 0,
  monitorDb: 0,
  tracks: [{ id: 'g', audible: true, levelDb: 0, pan: 0, racks }],
});
const withModel = planOf({ type: 22, key: 'a', params: {}, model: 'm', or: amp });
const withAmp = planOf({ key: 'a', ...amp });

async function rig({ models = bank, fail = false } = {}) {
  const started = [];
  const errors = [];
  let host;
  const player = await createEnginePlayer({
    sampleRate: SR,
    timers: false,
    models,
    onError: (error) => errors.push(error.message),
    start: async (rate, { withModels = false } = {}) => {
      if (withModels && fail) throw new Error('no file');
      started.push(withModels);
      host = await createDirectEngine(withModels ? larger : plain, {
        sampleRate: rate,
        tracks: LIMITS.tracks,
      });
      return { context: {}, host };
    },
  });
  const run = (frames) => host.render(frames)[0];
  /** Half a second from the start of the song. */
  const hear = async () => {
    player.play(0);
    await player.idle();
    const out = run(SR / 2);
    player.stop();
    await player.idle();
    run(1024);
    return out;
  };
  return { player, started, errors, run, hear, host: () => host };
}
const apart = (a, b) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);

describe('amp models in the engine player', () => {
  it('asks for the larger file only when a plan holds a model', async () => {
    const r = await rig();
    r.player.load(audio());
    r.player.setPlan(withAmp);
    await r.player.idle();
    expect(r.started).toEqual([false]);
  });

  it('starts again from it, keeps the audio and plays the model, the same every time', async () => {
    const r = await rig();
    r.player.load(audio());
    r.player.setPlan(withAmp);
    // A new engine's first Play fades its levels in over the first few hundred samples.
    await r.hear();
    const standIn = await r.hear();
    r.player.setPlan(withModel);
    await r.player.idle();
    expect(r.started).toEqual([false, true]);
    await r.hear();
    const first = await r.hear();
    const second = await r.hear();
    expect(Math.max(...first.map(Math.abs))).toBeGreaterThan(0.001);
    expect(apart(first, standIn)).toBeGreaterThan(0.01);
    expect(apart(first, second)).toBeLessThan(1e-6);
    expect(r.errors).toEqual([]);
  });

  it('waits for the stop when added while playing, then keeps the place', async () => {
    const r = await rig();
    r.player.load(audio());
    r.player.setPlan(withAmp);
    r.player.play(0);
    await r.player.idle();
    r.run(SR / 4);
    r.player.setPlan(withModel);
    await r.player.idle();
    expect(r.started).toEqual([false]);
    expect(r.run(1024).some((v) => v !== 0)).toBe(true);
    const at = r.host().mirror()[M.posSamples];
    r.player.stop();
    await r.player.idle();
    expect(r.started).toEqual([false, true]);
    r.run(1024);
    const after = r.host().mirror();
    expect(after[M.playing]).toBe(0);
    // Where it stopped, to within the block the stop took.
    expect(Math.abs(after[M.posSamples] - at)).toBeLessThanOrEqual(128);
  });

  it('says so in one line and plays the built-in amp when the file cannot start', async () => {
    const r = await rig({ fail: true });
    r.player.load(audio());
    r.player.setPlan(withAmp);
    await r.hear();
    const standIn = await r.hear();
    r.player.setPlan(withModel);
    await r.player.idle();
    expect(r.errors).toEqual(['The amp model could not be loaded, so the built-in amp plays.']);
    expect(apart(await r.hear(), standIn)).toBeLessThan(1e-6);
  });

  it('plays the built-in amp for a model that is not on this device', async () => {
    const r = await rig({ models: async () => ({}) });
    r.player.load(audio());
    r.player.setPlan(withModel);
    await r.player.idle();
    expect(r.started).toEqual([false]);
    expect((await r.hear()).some((v) => v !== 0)).toBe(true);
  });
});

describe('recording with a model in the monitoring chain', () => {
  async function take(chain) {
    let direct;
    let at = 0;
    const heard = [];
    const started = [];
    const run = (seconds) => {
      for (let done = 0; done < seconds * SR; done += 128) {
        const input = Float32Array.from(
          { length: 128 },
          (_, k) => 0.3 * Math.sin((2 * Math.PI * 220 * (at + k)) / SR)
        );
        heard.push(...direct.render(128, input)[0]);
        at += 128;
      }
    };
    const recorder = createEngineRecorder(
      { sampleRate: SR, resume: async () => {} },
      {
        models: bank,
        host: async (context, { withModels = false } = {}) => {
          started.push(withModels);
          direct = await createDirectEngine(withModels ? larger : plain, {
            sampleRate: SR,
            tracks: 8,
          });
          return { ...direct, node: {} };
        },
        base: () => {
          let state = { mic: 'off', output: 'Out', timing: { phase: 'idle', ms: null } };
          return {
            get state() {
              return state;
            },
            subscribe: () => () => {},
            open: async () => (state = { ...state, mic: 'ready' }),
            close() {},
          };
        },
        media: null,
        store: { put: async () => {}, chunk: async () => {}, remove: async () => {} },
        newId: () => 't',
      }
    );
    recorder.setMonitorChain(chain);
    await recorder.open();
    recorder.setHear(true);
    run(0.5);
    await recorder.start({ project: 'p', meta: { from: 1, bpm: 120 } });
    run(1);
    const stopping = recorder.stop();
    run(0.1);
    return { take: await stopping, heard: Float32Array.from(heard), started };
  }

  it('is heard through the model while the take stays dry', async () => {
    const through = await take(withModel.tracks[0].racks);
    const stood = await take(withAmp.tracks[0].racks);
    expect(through.started).toEqual([false, true]);
    expect(stood.started).toEqual([false]);
    expect(through.take.data.length).toBeGreaterThan(SR * 0.9);
    // The take is the microphone as it came in: no louder than the tone, and the same shape.
    expect(Math.max(...through.take.data.map(Math.abs))).toBeCloseTo(0.3, 2);
    const last = (x) => x.slice(SR, SR + 4800);
    expect(Math.max(...last(through.heard).map(Math.abs))).toBeGreaterThan(0.001);
    expect(apart(last(through.heard), last(stood.heard))).toBeGreaterThan(0.01);
  });
});
