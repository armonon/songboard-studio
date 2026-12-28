// Mix's plan played by the engine, against Mix's own mixing code on the same plan.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { createEnginePlayer, mixSong } from './enginePlayer.js';
import { MixCore } from '../mix/mixCore.js';
import { buildPlan } from '../mix/plan.js';
import { newEffect } from '../mix/effects.js';

const SR = 48000;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
const fxBytes = readFileSync(new URL('../fx/sattari-fx.wasm', import.meta.url));
const FRAMES = SR; // one second of audio
const LOOP = 0.75 * SR;

const tone = (hz, level) =>
  Float32Array.from({ length: FRAMES }, (_, i) =>
    i < LOOP
      ? level * Math.sin((2 * Math.PI * hz * i) / SR) * (i % 12000 < 2400 ? 1 : 0.2)
      : 0.05 * Math.sin((2 * Math.PI * hz * i) / SR)
  );
const sources = {
  beat: { l: tone(220, 0.4), r: tone(220, 0.4), loop: LOOP },
  bass: { l: tone(110, 0.3), r: tone(110, 0.3), loop: LOOP },
};
const strip = (id, extra = {}) => ({
  id,
  level: 0,
  pan: 0,
  mute: false,
  solo: false,
  chain: [],
  ...extra,
});
const session = (tracks) => ({ tempo: 120, master: { level: -2 }, tracks });

function mixRender(plan, frames) {
  const module = new WebAssembly.Module(fxBytes);
  const imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {};
    imports[from][name] = () => 0;
  }
  const x = new WebAssembly.Instance(module, imports).exports;
  x._initialize?.();
  const core = new MixCore(x, SR);
  core.setSources(sources);
  core.setPlan(plan);
  core.seek(0);
  const out = new Float32Array(frames);
  for (let at = 0; at < frames; at += 128) {
    core.process(128);
    out.set(core.outL.subarray(0, Math.min(128, frames - at)), at);
  }
  return { out, latency: core.latency() };
}

async function rig() {
  const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: 32 });
  const states = [];
  const player = await createEnginePlayer({
    sampleRate: SR,
    onState: (state) => states.push(state),
    onError: (error) => {
      throw error;
    },
    start: async () => ({ context: {}, host: engine }),
    timers: false,
  });
  return { engine, player, states };
}

async function engineRender(plan, frames) {
  const { engine, player } = await rig();
  player.load(sources);
  player.setPlan(plan);
  player.play(0);
  await player.idle();
  const [left] = engine.render(frames + 4096);
  const latency = engine.mirror()[6];
  return { out: left.slice(latency, latency + frames), player };
}

const difference = (a, b) => {
  let diff = 0;
  let level = 0;
  for (let i = 4800; i < a.length; i += 1) {
    diff += (a[i] - b[i]) ** 2;
    level += a[i] ** 2;
  }
  return diff === 0 ? -Infinity : 10 * Math.log10(diff / level);
};

const PLANS = {
  'levels, pan, master and a mute': () =>
    buildPlan(
      session([strip('beat', { level: -4, pan: 20 }), strip('bass', { pan: -35, mute: true })])
    ),
  'tone, squash, echo and space': () =>
    buildPlan(
      session([
        strip('beat', { chain: [newEffect('tone', { low: 4 }), newEffect('squash')] }),
        strip('bass', { chain: [newEffect('echo'), newEffect('reverb')] }),
      ])
    ),
  'the Finish stage': () =>
    buildPlan(session([strip('beat'), strip('bass')]), {
      finish: { gainDb: 6, ceilingDb: -1 },
    }),
};

describe("Mix's plan in the engine", () => {
  for (const [name, make] of Object.entries(PLANS)) {
    it(`sounds as Mix's own mixing does: ${name}`, async () => {
      const plan = make();
      const own = mixRender(plan, FRAMES + SR);
      const made = await engineRender(plan, FRAMES + SR);
      const ref = own.out.slice(own.latency);
      const db = difference(ref, made.out.subarray(0, ref.length));
      expect(db).toBeLessThan(-60);
      expect(made.player.skipped).toEqual([]);
    });
  }

  it('reports the playhead, meters and gain reduction, and stops after the tails', async () => {
    const { engine, player, states } = await rig();
    player.load(sources);
    const chain = [newEffect('squash', { startsAt: -40, ratio: 8 })];
    player.setPlan(buildPlan(session([strip('beat', { chain }), strip('bass')])));
    player.play(0);
    await player.idle();
    engine.render(SR / 2);
    player.report();
    const state = states.at(-1);
    expect(state.playing).toBe(true);
    expect(state.frame).toBeGreaterThan(20000);
    expect(state.tracks.beat.peak).toBeGreaterThan(0.01);
    const [key, pulling] = Object.entries(state.tracks.beat.readings)[0];
    expect(key).toContain(':comp');
    expect(Math.abs(pulling)).toBeGreaterThan(1);
    engine.render(5 * SR);
    player.report();
    player.report();
    expect(states.at(-1).playing).toBe(false);
  });

  it('lists effects that do not fit a track', () => {
    const chain = Array.from({ length: 5 }, () => newEffect('cleanUp'));
    const planned = mixSong(buildPlan(session([strip('beat', { chain })])), new Map(), {
      sampleRate: SR,
    });
    expect(planned.song.tracks[0].inserts).toHaveLength(8);
    expect(planned.skipped).toHaveLength(2);
  });
});
