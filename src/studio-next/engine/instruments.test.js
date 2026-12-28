// @vitest-environment node
// The instruments inside the engine, through the same messages the worklet takes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { CMD, SOURCE, TRACK, command, instrumentCommand } from './engineProtocol.js';

const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
const list = (...commands) => ({ type: 'commands', list: Float64Array.from(commands.flat()) });
const peak = (channel) => channel.reduce((top, v) => Math.max(top, Math.abs(v)), 0);
// inst_api.h
const NOTE_ON = 30;
const PAD_SAMPLE = 4;

const start = async () => createDirectEngine(bytes, { sampleRate: 48000, tracks: 4 });

describe('instruments in the engine', () => {
  it('a synth on a track sounds, and its look-ahead is reported', async () => {
    const engine = await start();
    engine.post(
      list(
        command(0, CMD.trackParam, 0, TRACK.source, 0, SOURCE.instrument(1)),
        instrumentCommand(0, 1, NOTE_ON, 60, 0, -1, 0, 0.8)
      )
    );
    const [left] = engine.render(4800);
    expect(peak(left)).toBeGreaterThan(0.01);
    // 48 samples of the instrument's limiter and 64 of the engine's.
    expect(engine.mirror()[6]).toBe(112);
  });

  it('plays pad audio handed over by the page', async () => {
    const engine = await start();
    const tone = Float32Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin(i / 8));
    engine.post({ type: 'padSource', instrument: 0, slot: 0, channels: [tone], rate: 48000 });
    engine.post(
      list(
        command(0, CMD.trackParam, 0, TRACK.source, 0, SOURCE.instrument(0)),
        instrumentCommand(0, 0, PAD_SAMPLE, 0, 0, 0, 0),
        instrumentCommand(0, 0, NOTE_ON, 36, 0, -1, 0, 1)
      )
    );
    const [left] = engine.render(4800);
    expect(peak(left)).toBeGreaterThan(0.05);
  });
});
