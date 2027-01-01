// Three songs through the real mixer code: what is heard, what is recorded, and what Arrange
// and the WAV make of it. The browser's audio thread is stood in for, block by block.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('./sources.js', () => ({
  rate: 48000,
  // Faster or slower by reading the source at another speed: enough to see where things land.
  stretch: async (channels, bpm, target) => {
    const n = Math.round((channels[0].length * bpm) / target);
    return channels.map((c) =>
      Float32Array.from({ length: n }, (_, i) => c[Math.floor((i * target) / bpm)] ?? 0)
    );
  },
}));
vi.mock('./store.js', () => ({
  read: async () => null,
  save: async () => {},
  writeTake: async () => {},
  saveSource: async () => {},
}));
vi.mock('../shell/keepStorage.js', () => ({ askToKeep: () => {} }));

const rate = 48000;
let mixer, Stage, blocksOf;
beforeEach(async () => {
  vi.resetModules();
  let Processor;
  globalThis.AudioWorkletProcessor = class {
    port = {
      postMessage: (data) => this.reply(data),
    };
  };
  globalThis.registerProcessor = (_, made) => (Processor = made);
  await import('./mixer.worklet.js');
  ({ Stage } = await import('./stage.js'));
  ({ blocksOf } = await import('./arrange.js'));
  mixer = new Processor();
  globalThis.currentFrame = 0;
});
afterEach(() => {
  for (const name of ['AudioWorkletProcessor', 'registerProcessor', 'currentFrame'])
    delete globalThis[name];
});

function song(name, bpm, key, { downbeat = 0, seconds = 24, stems = 4 } = {}) {
  const n = seconds * rate;
  // Each stem has a level of its own, so that the mix shows which ones are heard.
  const parts = Array.from({ length: stems }, (_, j) => {
    const data = new Float32Array(n);
    for (let beat = 0; ; beat++) {
      const at = Math.round((downbeat + (beat * 60) / bpm) * rate);
      if (at >= n) break;
      data.fill((0.01 * (j + 1)) / (beat % 4 ? 2 : 1), at, Math.min(n, at + 900));
    }
    return [data, data];
  });
  return {
    parts,
    meta: {
      name,
      hash: 'sha256:' + name,
      seconds,
      bpm,
      key,
      steady: true,
      beatsPerBar: 4,
      map: [
        [0, downbeat],
        [1, downbeat + 60 / bpm],
      ],
      stems: { from: stems === 4 ? 'given' : 'whole' },
    },
  };
}
function open() {
  const stage = new Stage();
  stage.ctx = {
    get currentTime() {
      return globalThis.currentFrame / rate;
    },
    resume: async () => {},
    close() {},
  };
  stage.ready = Promise.resolve();
  stage.node = { port: { postMessage: (data) => mixer.port.onmessage({ data }) } };
  mixer.reply = (data) => {
    const cb = stage.pending.get(data.id);
    stage.pending.delete(data.id);
    cb?.(data.at);
  };
  return stage;
}
/** Plays on for so many blocks, as the page would, and gives what came out. */
async function run(stage, blocks) {
  const out = new Float32Array(blocks * 128);
  for (let b = 0; b < blocks; b++) {
    const l = out.subarray(b * 128, b * 128 + 128);
    mixer.process(null, [[l, new Float32Array(128)]]);
    globalThis.currentFrame += 128;
    if (b % 11 === 0) {
      stage.tick();
      await Promise.resolve();
    }
  }
  await new Promise((done) => setTimeout(done));
  return out;
}
/** How far each song's bars are from song 1's, in beats. A half-time song counts half as many. */
const apart = (stage) => {
  const [one] = stage.sides;
  const lead = stage.beatAt(one, stage.position(one));
  return stage.sides.map((s) => {
    const off = stage.beatAt(s, stage.position(s)) - lead * s.times;
    return Math.abs(off - 4 * Math.round(off / 4));
  });
};
async function three(stage) {
  await stage.load(0, song('one', 120, 'A minor'));
  await stage.load(1, song('two', 126, 'C minor', { downbeat: 0.21 }));
  await stage.load(2, song('three', 62, 'E major', { downbeat: 0.4 }));
}

test('one press puts three songs in one tempo and one key', async () => {
  const stage = open();
  await three(stage);
  expect(stage.lined).toBe(false);
  await stage.matchAll();
  expect(stage.lined).toBe(true);
  expect(stage.bpm).toBe(120);
  // 62 is half of 124, not a very slow 120: it plays at 60, two shared beats to one of its own.
  expect(stage.sides.map((s) => s.target)).toEqual([120, 120, 60]);
  // A minor goes with C major. C minor is E flat major, and E major is E major.
  expect(stage.sides.map((s) => s.pitch)).toEqual([0, -3, -4]);
  expect(stage.matches()).toEqual([0, -3, -4]);
});

test('a song without a key keeps its own, and the others still match', async () => {
  const stage = open();
  await three(stage);
  stage.sides[1].asset.meta.key = '';
  await stage.matchAll();
  expect(stage.sides.map((s) => s.pitch)).toEqual([0, 0, -4]);
});

test('matching while songs play keeps their places and lines up the bars', async () => {
  const stage = open();
  await three(stage);
  await stage.play(0, 9 * rate);
  await stage.play(1, 3 * rate);
  await stage.play(2, 6 * rate);
  await run(stage, 100);
  const before = stage.sides.map((s) => stage.beatAt(s, stage.position(s)));
  await stage.matchAll();
  await run(stage, 20);
  for (const off of apart(stage)) expect(off).toBeLessThan(0.001);
  stage.sides.forEach((s, i) => {
    const moved = stage.beatAt(s, stage.position(s)) - before[i];
    expect(Math.abs(moved)).toBeLessThan(i ? 2.3 : 0.2);
  });
});

test('a matched song comes in on the next bar, and can be called back before it', async () => {
  const stage = open();
  await three(stage);
  await stage.matchAll();
  await stage.play(0);
  await run(stage, 300);
  stage.enter(1);
  expect(stage.sides[1].waiting).not.toBeNull();
  expect(stage.sides[1].playing).toBe(false);
  await run(stage, 800);
  expect(stage.sides[1].playing).toBe(true);
  expect(apart(stage)[1]).toBeLessThan(0.001);
  stage.enter(2);
  stage.stop(2);
  await run(stage, 800);
  expect(stage.sides[2].playing).toBe(false);
});

test('a jump in a matched song stays on the others’ beat', async () => {
  const stage = open();
  await three(stage);
  await stage.matchAll();
  const at = stage.frame() + 256;
  await Promise.all([stage.play(0, undefined, at), stage.play(1, undefined, at)]);
  await run(stage, 200);
  for (const to of [0, 1000, 300001]) {
    await stage.play(1, to, undefined, 'jump');
    expect(apart(stage)[1]).toBeLessThan(0.001);
    expect(stage.position(stage.sides[1])).toBeGreaterThanOrEqual(0);
  }
});

test('drums go out of every song in one move, and Undo brings back what was there', async () => {
  const stage = open();
  await three(stage);
  stage.toggle(1, 1);
  stage.stemAll(1, [true, true, true]);
  expect(stage.sides.map((s) => s.muted[1])).toEqual([true, true, true]);
  stage.revise(false);
  expect(stage.sides.map((s) => s.muted[1])).toEqual([false, true, false]);
  stage.revise(true);
  expect(stage.sides.map((s) => s.muted[1])).toEqual([true, true, true]);
});

test('a stem taken out just before a song comes in stays out', async () => {
  const stage = open();
  await three(stage);
  const at = stage.frame() + 4000;
  stage.play(2, 0, at);
  stage.toggle(2, 1);
  stage.level(2, -60);
  await run(stage, 60);
  expect(mixer.voices[9].to).toBe(0);
  expect(mixer.voices[8].to).toBeLessThan(0.001);
});

test('stopping a song that is about to start keeps it silent', async () => {
  const stage = open();
  await three(stage);
  stage.play(2, 0, stage.frame() + 4000);
  stage.stop(2);
  const out = await run(stage, 100);
  expect(out.every((x) => x === 0)).toBe(true);
});

test('stems that arrive after matching come in at the matched tempo and key', async () => {
  const stage = open();
  await stage.load(0, song('one', 120, 'A minor'));
  await stage.load(1, song('two', 100, 'C minor', { stems: 1 }));
  await stage.matchAll();
  await stage.play(0);
  stage.enter(1);
  await run(stage, 1000);
  const deck = stage.sides[1];
  const made = song('two-stems', 100, 'C minor');
  const ok = await stage.promote(1, deck, made, new AbortController().signal);
  expect(ok).toBe(true);
  expect(deck.asset).toBe(made);
  expect(deck.parts[0][0].length).toBe(20 * rate);
  expect([deck.target, deck.pitch]).toEqual([120, -3]);
});

test('a recording of three songs opens in Arrange as it was played, sample for sample', async () => {
  const stage = open();
  await three(stage);
  await stage.matchAll();
  await stage.record();
  const from = stage.rec.frame;
  const lead = from - stage.frame();
  const heard = [await run(stage, 700)];
  stage.stemAll(1, [true, true, true]);
  heard.push(await run(stage, 500));
  stage.level(2, -9);
  stage.fade(0.8);
  heard.push(await run(stage, 300));
  stage.stemAll(1, [false, false, true]);
  await stage.play(1, 5 * rate, undefined, 'jump');
  heard.push(await run(stage, 700));
  const project = await stage.finish();
  heard.push(await run(stage, 40));
  const live = Float32Array.from(heard.flatMap((a) => Array.from(a))).slice(lead);

  const { set } = project;
  expect(set.events.filter((e) => e.type === 'load').map((e) => e.song)).toEqual([0, 1, 2]);
  expect(new Set(project.blocks.map((b) => b.index)).size).toBe(12);
  expect(blocksOf(set)).toEqual(project.blocks);
  const last = set.events.at(-1).at;
  expect(Math.max(...project.blocks.map((b) => b.end))).toBeGreaterThan(last - 1000);

  stage.unsaved = stage.sides.map((s) => s.asset);
  const { l } = await stage.bounce(project);
  let different = 0;
  for (let i = 0; i < last - 200; i++) if (l[i] !== live[i]) different++;
  expect(l.some((x) => x > 0.01)).toBe(true);
  expect(different).toBe(0);
});

test('a tone move that lands together with a jump sounds the same in Arrange', async () => {
  const stage = open();
  await three(stage);
  await stage.matchAll();
  await stage.record();
  const lead = stage.rec.frame - stage.frame();
  const heard = [await run(stage, 200)];
  // A busy page hands over several moves at once: they wait for the jump and share its frame.
  stage.tone(0, 0, -6);
  stage.play(0, 3 * rate, undefined, 'jump');
  stage.tone(0, 0, -12);
  stage.fade(0.4);
  heard.push(await run(stage, 300));
  const project = await stage.finish();
  heard.push(await run(stage, 40));
  const live = Float32Array.from(heard.flatMap((a) => Array.from(a))).slice(lead);

  const frames = project.set.events.filter((e) => e.type !== 'load').map((e) => e.at);
  expect(new Set(frames).size).toBeLessThan(frames.length);
  stage.unsaved = stage.sides.map((side) => side.asset);
  const { l } = await stage.bounce(project);
  const last = project.set.events.at(-1).at;
  const different = [];
  for (let i = 0; i < last - 200; i++) if (l[i] !== live[i]) different.push(i);
  expect(different.slice(0, 5)).toEqual([]);
});

test('stopping ends every song and the recording on one frame', async () => {
  const stage = open();
  await three(stage);
  await stage.matchAll();
  await stage.record();
  await run(stage, 200);
  // The audio clock moves on by three blocks while the page works through the songs.
  let blocks = 3;
  const clock = vi
    .spyOn(stage, 'frame')
    .mockImplementation(() => (globalThis.currentFrame += blocks-- > 0 ? 128 : 0));
  const saved = stage.finish();
  clock.mockRestore();
  await run(stage, 40);
  const { set } = await saved;
  const ends = set.events.filter((e) => e.type === 'stop' || e.type === 'end').map((e) => e.at);
  expect(ends).toHaveLength(4);
  expect(new Set(ends).size).toBe(1);
});
