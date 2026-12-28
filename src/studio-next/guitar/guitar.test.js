import { describe, expect, it } from 'vitest';
import { BYPASS, CMD, FX } from '../engine/engineProtocol.js';
import fxCatalog from '../fx/catalog.json';
import { W } from '../mock/words.js';
import { STRINGS } from '../record/pitch.js';
import {
  EFFECTS,
  SLOTS,
  ampOf,
  chainLatency,
  chainLatencyMs,
  chainRacks,
  fits,
  setAmp,
  soundChain,
  switchEffect,
} from './guitarChain.js';
import {
  AMPS,
  AMP_LATENCY,
  AMP_TYPE,
  CABINETS,
  CABINET_TYPE,
  GUITAR_EFFECTS,
  ampCatalog,
} from './guitarEffects.js';
import {
  MOST_BYTES,
  ModelFileError,
  checkModel,
  modelFilesIn,
  modelSize,
  readModelFile,
  readModelText,
} from './modelFile.js';
import { createMonitorChain } from './monitorChain.js';
import { SOUNDS, SOUND_ORDER, firstSound } from './sounds.js';
import { IN_TUNE, TUNINGS, canHear, createTuner, readTuner } from './tuner.js';

const types = new Map([...fxCatalog, ...ampCatalog].map((t) => [t.type, t]));
const sine = (hz, rate = 48000, n = 4096) =>
  Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / rate));
const up = (hz, c) => hz * 2 ** (c / 1200);

describe('the amp in the catalogue', () => {
  it('is the amp and cabinet the rack makes under the same numbers', () => {
    // The Mix chat's effects keep 1 to 19; the guitar's start at 20.
    expect(AMP_TYPE).toBe(20);
    expect(CABINET_TYPE).toBe(21);
    for (const ours of ampCatalog) {
      const racks = fxCatalog.filter((t) => t.type === ours.type);
      expect(racks).toHaveLength(1);
      expect(racks[0].id).toBe(ours.id);
      expect(racks[0].params).toEqual(ours.params);
    }
  });

  it('has four amps and four cabinets, and presets that only name real controls', () => {
    expect(AMPS).toEqual(['Clean', 'Crunch', 'Lead', 'Bass']);
    expect(CABINETS).toHaveLength(4);
    for (const type of ampCatalog) {
      for (const preset of type.presets) {
        for (const one of preset.values.split(',')) {
          const [id, value] = one.split('=');
          const p = type.params.find((x) => x.id === id);
          expect(p, `${type.name} ${preset.name} ${id}`).toBeTruthy();
          expect(Number(value)).toBeGreaterThanOrEqual(p.min);
          expect(Number(value)).toBeLessThanOrEqual(p.max);
        }
      }
    }
    expect(ampCatalog[0].presets.map((p) => p.name)).toEqual(AMPS);
  });

  it('names the two controls of the card as the glossary does', () => {
    const names = ampCatalog[0].params.map((p) => p.name);
    expect(names).toContain('Gain');
    expect(names).toContain('Bright');
    expect(GUITAR_EFFECTS.amp.name).toBe(W.amp);
  });
});

describe('the Sounds', () => {
  it('are clean, crunch, lead and bass', () => {
    expect(SOUND_ORDER).toEqual(['clean', 'crunch', 'lead', 'bass']);
    expect(Object.keys(SOUNDS).sort()).toEqual([...SOUND_ORDER].sort());
    expect(firstSound('guitar')).toBe('clean');
    expect(firstSound('bass')).toBe('bass');
  });

  it.each(SOUND_ORDER)('%s is a chain the engine can hold, with every value in range', (sound) => {
    let n = 0;
    const chain = soundChain(sound, (fx) => `${fx}-${(n += 1)}`);
    expect(new Set(chain.map((e) => e.id)).size).toBe(chain.length);
    expect(chain.every((e) => e.on && EFFECTS[e.fx])).toBe(true);
    expect(ampOf(chain)).toBeTruthy();
    expect(fits(chain)).toBe(true);
    const racks = chainRacks(chain);
    expect(racks.length).toBeLessThanOrEqual(SLOTS);
    for (const rack of racks) {
      const type = types.get(rack.type);
      expect(type, `type ${rack.type}`).toBeTruthy();
      for (const [index, value] of Object.entries(rack.params)) {
        const p = type.params[index];
        expect(p, `${type.name} control ${index}`).toBeTruthy();
        expect(value, `${type.name} ${p.id}`).toBeGreaterThanOrEqual(p.min);
        expect(value, `${type.name} ${p.id}`).toBeLessThanOrEqual(p.max);
      }
    }
    // The amp is followed at once by its cabinet.
    const at = racks.findIndex((r) => r.type === AMP_TYPE);
    expect(racks[at + 1].type).toBe(CABINET_TYPE);
  });

  it.each(SOUND_ORDER)('%s delays Hear myself by the amp alone: 32 samples', (sound) => {
    const chain = soundChain(sound);
    expect(AMP_LATENCY).toBe(32);
    expect(chainLatency(chain, 48000)).toBe(32);
    expect(chainLatency(chain, 44100)).toBe(32);
    expect(chainLatencyMs(chain, 48000)).toBe(0.7);
  });

  it('uses each amp once, with its own cabinet', () => {
    const chains = SOUND_ORDER.map((s) => soundChain(s));
    expect(chains.map((c) => ampOf(c).values.amp)).toEqual([0, 1, 2, 3]);
    // The cabinet is an effect of its own, straight after the amp.
    expect(chains.map((c) => c[c.indexOf(ampOf(c)) + 1])).toMatchObject(
      [0, 1, 2, 3].map((cabinet) => ({ fx: 'cabinet', values: { cabinet } }))
    );
  });
});

describe('editing the chain', () => {
  it('Gain and Bright change the amp and nothing else', () => {
    const chain = soundChain('lead');
    const next = setAmp(chain, { gain: 8.5, bright: 20 });
    expect(ampOf(next).values.gain).toBe(8.5);
    expect(ampOf(next).values.bright).toBe(10);
    expect(ampOf(chain).values.gain).toBe(6);
    expect(next.filter((e) => e.fx !== 'amp')).toEqual(chain.filter((e) => e.fx !== 'amp'));
    expect(ampOf(setAmp(chain, { bright: 2 })).values.gain).toBe(6);
  });

  it('a switch turns an effect off without losing its settings, and the delay stays', () => {
    const chain = soundChain('crunch');
    const off = switchEffect(chain, 'amp', false);
    expect(ampOf(off).on).toBe(false);
    expect(ampOf(off).values).toEqual(ampOf(chain).values);
    expect(
      chainRacks(off)
        .filter((r) => r.bypass)
        .map((r) => r.type)
    ).toEqual([AMP_TYPE, CABINET_TYPE]);
    expect(chainLatency(off, 48000)).toBe(32);
    expect(ampOf(switchEffect(off, 'amp', true)).on).toBe(true);
  });

  it('a switch adds an effect that is not there, in the right place', () => {
    const crunch = soundChain('crunch');
    const withEcho = switchEffect(crunch, 'echo', true);
    expect(withEcho.map((e) => e.fx)).toEqual(['cleanUp', 'amp', 'cabinet', 'echo', 'reverb']);
    const bass = soundChain('bass');
    expect(switchEffect(bass, 'reverb', true).map((e) => e.fx)).toEqual([
      'squash',
      'amp',
      'cabinet',
      'reverb',
    ]);
    expect(switchEffect(bass, 'echo', false)).toBe(bass);
    const bare = [{ id: 'r', fx: 'reverb', on: true, values: EFFECTS.reverb.start }];
    expect(switchEffect(bare, 'amp', true).map((e) => e.fx)).toEqual(['amp', 'cabinet', 'reverb']);
    // The card's Amp switch is the amp with its cabinet.
    const off = switchEffect(crunch, 'amp', false);
    expect(off.filter((e) => !e.on).map((e) => e.fx)).toEqual(['amp', 'cabinet']);
  });

  it('Clean up in front of the amp uses no look-ahead, so it adds no delay', () => {
    const gate = fxCatalog.find((t) => t.id === 'gate');
    const lookahead = gate.params.findIndex((p) => p.id === 'lookahead');
    expect(EFFECTS.cleanUp.racks(EFFECTS.cleanUp.start)[0].params[lookahead]).toBe(0);
    expect(
      chainLatency([{ id: 'c', fx: 'cleanUp', on: true, values: EFFECTS.cleanUp.start }], 48000)
    ).toBe(0);
  });
});

describe('the tuner', () => {
  it('keeps the Record screen’s strings for the standard tuning', () => {
    expect(TUNINGS.standard.strings.map((s) => s.hz)).toEqual(STRINGS.map((s) => s.hz));
    expect(TUNINGS.standard.strings.map((s) => s.string)).toEqual(STRINGS.map((s) => s.string));
    expect(W[TUNINGS.standard.word]).toBe('Standard');
  });

  it('says low, high or in tune with the glossary’s sentences', () => {
    const low = readTuner(up(110, -20));
    expect([low.name, low.string, low.state, W[low.words]]).toEqual(['A', 5, 'low', W.tunerLow]);
    expect(low.cents).toBeCloseTo(-20, 5);
    expect(readTuner(up(196, 12)).state).toBe('high');
    expect(readTuner(up(196, IN_TUNE - 1)).state).toBe('good');
    expect(W[readTuner(329.63).words]).toBe(W.tunerGood);
    expect(readTuner(0)).toBeNull();
  });

  it('judges against a string chosen by hand, and against another tuning', () => {
    const forced = readTuner(100, 'standard', 0);
    expect([forced.name, forced.string, forced.state]).toEqual(['E', 6, 'high']);
    const drop = readTuner(73.42, 'dropD');
    expect([drop.name, drop.string, drop.state]).toEqual(['D', 6, 'good']);
    expect(readTuner(73.42, 'standard').state).toBe('low');
  });

  it('hears a string through the Record screen’s ear', () => {
    for (const s of TUNINGS.standard.strings) {
      const heard = createTuner().hear(sine(up(s.hz, 9)), 48000);
      expect(heard.string).toBe(s.string);
      expect(Math.abs(heard.cents - 9)).toBeLessThan(2);
    }
  });

  it('holds steady: one stray reading does not move it, and silence clears it', () => {
    const tuner = createTuner({ quiet: 2 });
    tuner.pitch(110);
    tuner.pitch(110.2);
    expect(tuner.pitch(220).name).toBe('A');
    expect(tuner.pitch(220).hz).toBeCloseTo(220, 5);
    expect(tuner.pitch(null)).not.toBeNull();
    expect(tuner.pitch(null)).toBeNull();
  });

  it('knows which strings the ear cannot hear yet', () => {
    expect(TUNINGS.bass.strings.map(canHear)).toEqual([false, false, true, true]);
    expect(TUNINGS.dropD.strings.every(canHear)).toBe(true);
  });
});

describe('the chain on a running engine', () => {
  const engine = () => {
    const posts = [];
    const sent = [];
    const monitor = createMonitorChain({
      post: (m) => posts.push(m),
      send: (commands) => sent.push(...commands),
      track: 2,
    });
    const take = () => [posts.splice(0), sent.splice(0)];
    return { monitor, take };
  };
  // A command is [frame, type, a, b, c, x, y, z].
  const of = (sent, type) => sent.filter((c) => c[1] === type);

  it('makes each effect once and sets it in its slot, in order', () => {
    const { monitor, take } = engine();
    const racks = chainRacks(soundChain('lead'));
    monitor.set(racks);
    const [posts, sent] = take();
    expect(posts.map((p) => [p.type, p.rackType])).toEqual(
      racks.map((r) => ['rackCreate', r.type])
    );
    expect(new Set(posts.map((p) => p.handle)).size).toBe(racks.length);
    expect(posts.find((p) => p.rackType === AMP_TYPE).params).toContainEqual([0, 2]);
    expect(of(sent, CMD.insertSet).map((c) => [c[2], c[3], c[4], c[5]])).toEqual(
      posts.map((p, i) => [2, i, FX.rack, p.handle])
    );
  });

  it('sends only what changed when a control moves or an effect is switched off', () => {
    const { monitor, take } = engine();
    const chain = soundChain('crunch', (fx) => fx);
    monitor.set(chainRacks(chain));
    take();
    monitor.set(chainRacks(setAmp(chain, { gain: 7 })));
    let [posts, sent] = take();
    expect(posts).toEqual([]);
    // Crunch: Clean up is two units, so the amp is in slot 2; Gain is its control 1.
    expect(sent.map((c) => c.slice(1, 6))).toEqual([[CMD.insertParam, 2, 2, 1, 7]]);
    monitor.set(chainRacks(switchEffect(setAmp(chain, { gain: 7 }), 'amp', false)));
    [posts, sent] = take();
    expect(posts).toEqual([]);
    expect(sent.map((c) => c.slice(1, 6))).toEqual([
      [CMD.insertParam, 2, 2, BYPASS, 1],
      [CMD.insertParam, 2, 3, BYPASS, 1],
    ]);
  });

  it('another Sound replaces the effects and gives the old ones back one change later', () => {
    const { monitor, take } = engine();
    monitor.set(chainRacks(soundChain('lead')));
    const [made] = take();
    monitor.set(chainRacks(soundChain('bass')));
    const [posts, sent] = take();
    expect(posts.every((p) => p.type === 'rackCreate')).toBe(true);
    expect(posts).toHaveLength(3);
    expect(
      of(sent, CMD.insertSet)
        .filter((c) => c[4] === FX.none)
        .map((c) => c[3])
    ).toEqual([3, 4, 5, 6]);
    monitor.clear();
    const [after] = take();
    expect(
      after
        .filter((p) => p.type === 'rackFree')
        .map((p) => p.handle)
        .sort()
    ).toEqual(made.map((p) => p.handle).sort());
    expect(monitor.slots).toEqual([]);
    // Sixteen handles are enough to go from any Sound to any other for ever.
    for (let i = 0; i < 40; i += 1) monitor.set(chainRacks(soundChain(SOUND_ORDER[i % 4])));
    expect(monitor.slots.length).toBe(chainRacks(soundChain('bass')).length);
  });

  it('refuses a chain longer than a track holds', () => {
    const { monitor } = engine();
    const long = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, type: 1, params: {} }));
    expect(() => monitor.set(long)).toThrow(/8 effects/);
  });
});

describe('a player’s own amp model file', () => {
  // A made-up file of the right form. Its numbers are not a model of anything.
  const made = (over = {}) =>
    JSON.stringify({
      version: '0.5.4',
      architecture: 'WaveNet',
      config: { layers: [{ channels: 16 }, { channels: 8 }], head: null, head_scale: 0.02 },
      metadata: { name: 'Made up', loudness: -20.5 },
      sample_rate: 48000,
      weights: [0.25, -0.5, 0.02],
      ...over,
    });
  const said = (text) => {
    try {
      readModelText(text);
    } catch (error) {
      expect(error).toBeInstanceOf(ModelFileError);
      return error.message;
    }
    return null;
  };

  it('splits a file into its description and its weights', () => {
    const { head, weights, about } = readModelText(made());
    expect(Array.from(weights)).toEqual([0.25, -0.5, Math.fround(0.02)]);
    expect(JSON.parse(head).weights).toEqual([]);
    expect(JSON.parse(head).config.layers[0].channels).toBe(16);
    expect(about).toEqual({
      kind: 'WaveNet',
      version: '0.5.4',
      size: 'standard',
      sampleRate: 48000,
      weights: 3,
      name: 'Made up',
      loudness: -20.5,
    });
  });

  it('names the usual sizes', () => {
    const net = (channels) => ({ layers: [{ channels }] });
    expect([16, 12, 8, 4, 3].map((c) => modelSize('WaveNet', net(c)))).toEqual([
      'standard',
      'lite',
      'feather',
      'nano',
      'other',
    ]);
    expect(modelSize('LSTM', {})).toBe('lstm');
    expect(modelSize('SlimmableContainer', {})).toBe('other');
  });

  it.each([
    ['nothing', '', 'This file is empty.'],
    ['a letter', 'Dear amp,', 'This is not an amp model file: it could not be read.'],
    ['a list', '[1, 2]', 'This is not an amp model file.'],
    ['half a file', made().slice(0, 60), 'This is not an amp model file: it could not be read.'],
    [
      'no weights',
      made({ weights: undefined }),
      'This is not an amp model file: it has no "weights".',
    ],
    [
      'no kind',
      made({ architecture: undefined }),
      'This is not an amp model file: it has no "architecture".',
    ],
    [
      'a version that is a number',
      made({ version: 5 }),
      'This is not an amp model file: its version or kind is not text.',
    ],
    [
      'weights that are words',
      made({ weights: ['a'] }),
      'This amp model file is damaged: one of its weights is not a number.',
    ],
    [
      'weights that are not a list',
      made({ weights: 3 }),
      'This is not an amp model file: it has no "weights".',
    ],
  ])('refuses %s with one plain sentence', (_, text, sentence) => {
    expect(said(text)).toBe(sentence);
  });

  it('reads a dropped file, and refuses an empty or huge one before reading it', async () => {
    const file = (text, size = text.length) => ({ name: 'mine.nam', size, text: async () => text });
    expect((await readModelFile(file(made()))).about.name).toBe('Made up');
    await expect(readModelFile(file('', 0))).rejects.toThrow('This file is empty.');
    let read = false;
    const huge = { size: MOST_BYTES + 1, text: async () => ((read = true), '') };
    await expect(readModelFile(huge)).rejects.toThrow('This file is too big to be an amp model.');
    expect(read).toBe(false);
    await expect(
      readModelFile({ size: 5, text: async () => Promise.reject(new Error('x')) })
    ).rejects.toThrow('This file could not be read.');
    expect(
      modelFilesIn([{ name: 'a.NAM' }, { name: 'b.wav' }, { name: 'c.nam' }]).map((f) => f.name)
    ).toEqual(['a.NAM', 'c.nam']);
  });

  // A stand-in for the effects module: enough to follow what checkModel passes and frees.
  const standIn = ({ build }) => {
    const memory = new WebAssembly.Memory({ initial: 4 });
    let top = 1024;
    const held = new Set();
    const x = {
      memory,
      malloc: (n) => {
        const at = top;
        top += (n + 7) & ~7;
        held.add(at);
        return at;
      },
      free: (at) => held.delete(at),
      sat_model_build: (headAt, headLength, weightsAt, count, rate, prewarm, messageAt, room) =>
        build({ headAt, headLength, weightsAt, count, rate, prewarm, messageAt, room, memory }),
      sat_model_info: (model, which) => [48000, 0, 4092, 13802, 1, -18.5][which],
      sat_model_free: (model) => held.delete(`model${model}`),
    };
    return { x, held };
  };

  it('builds the model once away from the audio thread and reports what it needs', () => {
    let seen = null;
    const { x, held } = standIn({
      build: (call) => {
        const bytes = new Uint8Array(call.memory.buffer, call.headAt, call.headLength);
        seen = {
          head: new TextDecoder().decode(bytes.slice()),
          weights: Array.from(new Float32Array(call.memory.buffer, call.weightsAt, call.count)),
          rate: call.rate,
          prewarm: call.prewarm,
        };
        held.add('model7');
        return 7;
      },
    });
    const parts = readModelText(made());
    expect(checkModel(x, parts, 44100)).toEqual({
      modelRate: 48000,
      anyRate: false,
      suitsRate: false,
      warmSamples: 4092,
      warmMs: 92.8,
      weights: 13802,
      loudness: -18.5,
    });
    expect(seen.head).toBe(parts.head);
    expect(seen.weights).toEqual(Array.from(parts.weights));
    expect([seen.rate, seen.prewarm]).toEqual([44100, 1]);
    expect(checkModel(x, parts, 48000).suitsRate).toBe(true);
    // The model and all three pieces of memory were given back.
    expect(held.size).toBe(0);
  });

  it('passes on the module’s own sentence, and turns a stopped module into one', () => {
    const sentence = 'This kind of amp model is not supported (Transformer).';
    const refusing = standIn({
      build: ({ memory, messageAt }) => {
        new Uint8Array(memory.buffer).set(new TextEncoder().encode(`${sentence}\0`), messageAt);
        return 0;
      },
    });
    const parts = readModelText(made());
    expect(() => checkModel(refusing.x, parts, 48000)).toThrow(sentence);
    expect(refusing.held.size).toBe(0);
    const trapping = standIn({
      build: () => {
        throw new WebAssembly.RuntimeError('unreachable');
      },
    });
    expect(() => checkModel(trapping.x, parts, 48000)).toThrow(
      'This amp model could not be loaded.'
    );
    expect(trapping.held.size).toBe(0);
    expect(() => checkModel({}, parts, 48000)).toThrow('Amp models are not part of this build.');
  });
});
