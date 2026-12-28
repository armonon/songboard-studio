// The Record screen's recorder over the engine, with a software loopback for the microphone.
// The browser recorder underneath is stood in for; chrome-recorder.mjs runs the real one.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { createEngineRecorder } from './engineRecorder.js';
import { RACK } from './engineProtocol.js';

const SR = 48000;
const ROUND = 912; // 19 ms
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));

/** The calls of record/recorder.js that the engine recorder leaves to it. */
function standIn() {
  let state = { mic: 'off', input: 'Mic', output: 'Out', timing: { phase: 'idle', ms: null } };
  const timing = (ms, fresh) => ({ ...state, timing: { phase: 'measured', ms, fresh } });
  return () => ({
    get state() {
      return state;
    },
    subscribe: () => () => {},
    open: async () => {
      state = { ...state, mic: 'ready' };
    },
    setShift: (ms) => {
      state = timing(ms, false);
    },
    cancelCheck() {},
    close() {},
  });
}

async function rig({ loop = true, sing = null } = {}) {
  const direct = await createDirectEngine(bytes, { sampleRate: SR, tracks: 8 });
  const heard = [];
  const line = new Float32Array(1 << 16);
  let at = 0;
  const run = (seconds) => {
    for (let done = 0; done < seconds * SR; done += 128) {
      const input = new Float32Array(128);
      for (let k = 0; k < 128; k += 1)
        input[k] = sing
          ? sing(at + k)
          : loop && at + k >= ROUND
            ? line[(at + k - ROUND) % line.length]
            : 0;
      const [left] = direct.render(128, input);
      heard.push(...left);
      for (let k = 0; k < 128; k += 1) line[(at + k) % line.length] = left[k];
      at += 128;
    }
  };
  const host = { ...direct, node: {}, mirror: () => direct.mirror() };
  const saved = new Map();
  const store = {
    put: async (record) => saved.set(record.id, { record, chunks: [] }),
    chunk: async (id, i, data) => (saved.get(id).chunks[i] = data),
    remove: async (id) => saved.delete(id),
  };
  const recorder = createEngineRecorder(
    { sampleRate: SR, resume: async () => {} },
    {
      host: async () => host,
      base: standIn(),
      media: null,
      store,
      newId: () => 'take-1',
      wait: async (seconds) => run(seconds),
    }
  );
  await recorder.open();
  return { recorder, run, saved, heard };
}

describe('the recorder over the engine', () => {
  it('times the loop as the round trip alone, in milliseconds', async () => {
    const { recorder } = await rig();
    await recorder.check();
    expect(recorder.state.timing).toMatchObject({ phase: 'measured', ms: 19, fresh: true });
    recorder.setShift(30);
    expect(recorder.state.timing).toMatchObject({ ms: 30, fresh: false });
  });

  it('says the check failed when nothing comes back', async () => {
    const { recorder } = await rig({ loop: false });
    await recorder.check();
    expect(recorder.state.timing).toMatchObject({ phase: 'failed', ms: null });
  });

  it('records from the end of the count-in, stored in pieces, with the wave drawn', async () => {
    const { recorder, run, saved } = await rig();
    recorder.setShift(19);
    const meta = { from: 2, bpm: 96, shift: 0.019 };
    expect(await recorder.start({ project: 'p', meta, countIn: 2.5 })).toBe('take-1');
    expect(recorder.state.recording).toBe(true);
    run(2.5 + 1.5);
    const stopping = recorder.stop();
    run(0.1);
    const take = await stopping;
    expect(take.shift).toBe(0.019);
    expect(take.seconds).toBeCloseTo(1.5, 1);
    expect(recorder.state.wave.length).toBe(Math.floor(take.data.length / 2400));
    const { chunks, record } = saved.get('take-1');
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.reduce((n, c) => n + c.length, 0)).toBe(take.data.length);
    expect(record.meta).toBe(meta);
  });

  // A tone 35 cents above A3, through Auto Pitch in A minor.
  const sung = (n) => 0.3 * Math.sin((2 * Math.PI * 220 * 2 ** (35 / 1200) * n) / SR);
  const autoPitch = { type: RACK.autopitch, params: { 0: 9, 1: 1, 2: 100, 3: 3, 4: 1 } };

  async function sang(chain) {
    const made = await rig({ sing: sung });
    const { recorder, run, heard } = made;
    recorder.setMonitorChain(chain);
    recorder.setHear(true);
    run(0.5);
    const meta = { from: 1, bpm: 120, shift: 0 };
    await recorder.start({ project: 'p', meta, countIn: 0 });
    run(1);
    const stopping = recorder.stop();
    run(0.1);
    const take = await stopping;
    // Cents of what was heard, from the rising zero crossings of its last half second.
    const tail = heard.slice(-SR / 2 - 6400, -6400);
    const up = [];
    for (let i = 1; i < tail.length; i += 1)
      if (tail[i - 1] < 0 && tail[i] >= 0) up.push(i - 1 + tail[i - 1] / (tail[i - 1] - tail[i]));
    const hz = ((up.length - 1) * SR) / (up.at(-1) - up[0]);
    return { take, cents: 1200 * Math.log2(hz / 220), frames: recorder.monitorFrames(), made };
  }

  it('is heard through the chain at 96 samples while the take stays dry and in place', async () => {
    const dry = await sang([]);
    const through = await sang([autoPitch]);
    expect(dry.cents).toBeCloseTo(35, 0);
    expect(Math.abs(through.cents)).toBeLessThan(3);
    expect(through.frames).toBe(96);
    // The take is the microphone's own samples, opened 96 frames later than without the chain.
    const first = (take) => {
      for (let n = 0; n < 4 * SR; n += 1)
        if ([0, 1, 2, 500, 5000].every((i) => take.data[i] === Math.fround(sung(n + i)))) return n;
      return -1;
    };
    expect(first(dry.take)).toBeGreaterThan(0);
    expect(first(through.take) - first(dry.take)).toBe(96);
    through.made.recorder.setHear(false);
    through.made.run(0.3);
    expect(through.made.recorder.monitorFrames()).toBe(0);
  });
});
