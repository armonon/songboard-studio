// What Play gives is what Export writes, effects with a memory included. The engine here is the
// real one, in this thread: one that has been sitting idle (or has played before), against the
// fresh one an export renders with.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from '../engine/directEngine.js';
import { createEnginePlayer } from '../engine/enginePlayer.js';
import { CMD, LIMITS, M, command } from '../engine/engineProtocol.js';
import { demoSession, demoSources, RATE } from './demoSong.js';
import { newEffect } from './effects.js';
import { renderPlanEngine } from './engineRender.js';
import { buildPlan } from './plan.js';
import { createPlayer } from './sound.js';

const bytes = readFileSync(new URL('../engine/sattari-engine.wasm', import.meta.url));
const sources = demoSources(2);
const plan = buildPlan(demoSession());
const frames = sources[Object.keys(sources)[0]].l.length;

/** The difference from `file`, in dB under it; -Infinity when every sample is the same. */
function difference(file, heard) {
  let diff = 0;
  let level = 0;
  for (const side of ['l', 'r']) {
    for (let i = 0; i < file[side].length; i += 1) {
      diff += (file[side][i] - heard[side][i]) ** 2;
      level += file[side][i] ** 2;
    }
  }
  return diff === 0 ? -Infinity : 10 * Math.log10(diff / level);
}

/** A player that stays, as Mix's does; `play` returns what comes out from the Play on. */
async function livePlayer(song = plan, make = createEnginePlayer) {
  const engine = await createDirectEngine(bytes, { sampleRate: RATE, tracks: LIMITS.tracks });
  const player = await make({
    sampleRate: RATE,
    start: async () => ({ context: {}, host: engine }),
    timers: false,
  });
  player.load(sources);
  player.setPlan(song);
  await player.idle?.();
  return {
    idle: (seconds) => void engine.render(Math.round(seconds * RATE)),
    async play() {
      player.play(0);
      await player.idle?.();
      // As renderPlanEngine reads it: the delay is known once a block has run.
      const first = engine.render(128);
      const skip = engine.mirror()[M.latency];
      const rest = engine.render(frames + skip);
      const side = (c) => {
        const out = new Float32Array(frames);
        for (let i = 0; i < frames; i += 1) {
          const at = i + skip;
          out[i] = at < 128 ? first[c][at] : rest[c][at - 128];
        }
        return out;
      };
      return { l: side(0), r: side(1) };
    },
    async stop() {
      player.stop();
      await player.idle();
    },
  };
}

describe('a song with Auto Pitch on the voice', () => {
  // As shellProject.js hands a project's key to the plan.
  const session = { ...demoSession(), pitchKey: { tonic: 9, mode: 'minor' } };
  session.tracks[0].chain.unshift(newEffect('autoPitch'));
  const tuned = buildPlan(session);

  it("stays on the engine, under Mix's own player", async () => {
    let chosen = null;
    const engine = await createDirectEngine(bytes, { sampleRate: RATE, tracks: LIMITS.tracks });
    const player = await createPlayer(
      {
        sampleRate: RATE,
        start: async () => ({ context: {}, host: engine }),
        timers: false,
      },
      {
        core: () => {
          chosen = 'core';
          throw new Error('the simpler path was taken');
        },
      }
    );
    player.load(sources);
    player.setPlan(tuned);
    expect(player.kind).toBe('engine');
    expect(chosen).toBe(null);
  }, 120000);

  it('plays as it is exported, and is heard', async () => {
    expect(tuned.tracks[0].racks.some((r) => r.key.includes('autoPitch'))).toBe(true);
    const file = await renderPlanEngine(bytes, RATE, sources, tuned);
    const live = await livePlayer(tuned);
    await live.play();
    await live.stop();
    live.idle(0.5);
    const db = difference(file, await live.play());
    const without = difference(file, await renderPlanEngine(bytes, RATE, sources, plan));
    process.stdout.write(
      `Auto Pitch: played ${db.toFixed(1)} dB from the exported file; without it ${without.toFixed(1)} dB\n`
    );
    expect(db).toBe(-Infinity);
    expect(without).toBeGreaterThan(-60);
  }, 120000);
});

describe('a song with reverb', () => {
  it('plays as it is exported, after the engine has sat idle', async () => {
    expect(plan.tracks.some((t) => t.racks.some((r) => r.key.includes('reverb')))).toBe(true);
    const file = await renderPlanEngine(bytes, RATE, sources, plan);
    const live = await livePlayer();
    live.idle(3.7);
    const db = difference(file, await live.play());
    process.stdout.write(`idle 3.7 s, then Play: ${db.toFixed(1)} dB from the exported file\n`);
    expect(db).toBe(-Infinity);
  }, 120000);

  it('plays as it is exported, the second time too', async () => {
    const file = await renderPlanEngine(bytes, RATE, sources, plan);
    const live = await livePlayer();
    await live.play();
    await live.stop();
    live.idle(0.5);
    const db = difference(file, await live.play());
    process.stdout.write(
      `played, stopped, played again: ${db.toFixed(1)} dB from the exported file\n`
    );
    expect(db).toBe(-Infinity);
  }, 120000);
});

describe('an input you are listening to', () => {
  // A burst into a track with reverb, then quiet: the tail must be the same with and without
  // Play being pressed over it. The track's own audio is silent.
  async function tail(press, through) {
    const engine = await createDirectEngine(bytes, { sampleRate: RATE, tracks: LIMITS.tracks });
    const player = await createEnginePlayer({
      sampleRate: RATE,
      start: async () => ({ context: {}, host: engine }),
      timers: false,
    });
    const silent = new Float32Array(RATE);
    player.load({ mic: { l: silent, r: silent } });
    player.setPlan(
      buildPlan({
        tempo: 120,
        master: { level: 0 },
        tracks: [
          { id: 'mic', level: 0, pan: 0, chain: [newEffect('reverb', { amount: 60, length: 3 })] },
        ],
      })
    );
    await player.idle();
    engine.post({ type: 'recordPrepare' });
    engine.send([command(0, CMD.arm, 0, 1, through ? 1 : 0)]);
    engine.render(RATE / 2);
    const burst = Float32Array.from({ length: RATE / 4 }, (_, i) => 0.5 * Math.sin(i * 0.05));
    engine.render(burst.length, burst);
    engine.render(RATE / 4, new Float32Array(RATE / 4));
    if (press) engine.send([command(0, CMD.play)]);
    return engine.render(RATE / 2, new Float32Array(RATE / 2))[0];
  }
  const level = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);

  it('rings on through Play', async () => {
    const without = await tail(false, true);
    const pressed = await tail(true, true);
    expect(level(without)).toBeGreaterThan(1e-3);
    let worst = 0;
    for (let i = 0; i < without.length; i += 1)
      worst = Math.max(worst, Math.abs(without[i] - pressed[i]));
    process.stdout.write(`listened-to tail: Play changes it by at most ${worst}\n`);
    expect(worst).toBeLessThan(1e-6);
  }, 120000);
});
