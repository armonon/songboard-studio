// @vitest-environment node
/* global process */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CMD,
  KIT_NAMES,
  LIMITS,
  P,
  PAD,
  PAD_KEYS,
  PAD_NAMES,
  PRESET_NAMES,
  R,
  SCALES,
  STYLE_NAMES,
  TYPE,
  command,
  stepCommand,
} from './instrumentProtocol.js';
import { beatCommands, emptyGrid, noteRows, styleGrid } from './benchModel.js';
import {
  createInstrument,
  findSlices,
  instantiate,
  render,
  send,
  slicesToPads,
} from './instrumentRuntime.js';
import { midiAvailable, openMidi, parseMidi } from './midiInput.js';
import { degreeNote, starterBass, starterChords } from './starterNotes.js';

const header = readFileSync(join(process.cwd(), 'wasm/dsp/src/inst_api.h'), 'utf8');
const bare = header.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every `NAME = number` of the header that starts with `prefix`, without the prefix. */
const numbers = (prefix) =>
  Object.fromEntries(
    [...bare.matchAll(new RegExp(`\\b${prefix}([A-Z0-9_]+)\\s*=\\s*(\\d+)`, 'g'))].map((m) => [
      m[1],
      Number(m[2]),
    ])
  );
const define = (name) => Number(header.match(new RegExp(`#define SAT_INST_${name}\\s+(\\d+)`))[1]);

describe('the page and the C header agree', () => {
  it('commands, parameters and readings', () => {
    expect(numbers('SAT_I_')).toEqual(CMD);
    const { COUNT, ...params } = numbers('SAT_P_');
    expect(params).toEqual(P);
    expect(COUNT).toBe(P.MONO + 1);
    expect(numbers('SAT_PAD_')).toEqual(PAD);
    expect(numbers('SAT_R_')).toEqual(R);
    expect(TYPE).toEqual({ pads: 0, synth: 1 });
  });
  it('sizes and names', () => {
    expect([define('PADS'), define('STEPS'), define('NOTES'), define('PAD_NOTE')]).toEqual([
      LIMITS.pads,
      LIMITS.steps,
      LIMITS.notes,
      LIMITS.padNote,
    ]);
    expect([
      PAD_NAMES.length,
      PAD_KEYS.length,
      KIT_NAMES.length,
      PRESET_NAMES.length,
      STYLE_NAMES.length,
    ]).toEqual([
      define('PADS'),
      define('PADS'),
      define('KITS'),
      define('PRESETS'),
      define('PATTERN_STYLES'),
    ]);
  });
});

describe('notes to start from', () => {
  it('stay in the key and fill four bars', () => {
    for (let scale = 0; scale < SCALES.length; scale += 1) {
      for (let key = 0; key < 12; key += 1) {
        const parent = SCALES[[0, 1, 0, 3, 4, 5, 6, 7, 8, 9, 0, 1, 1][scale]].steps;
        for (const note of [...starterBass(key, scale), ...starterChords(key, scale)]) {
          expect(parent).toContain((((note.note - key) % 12) + 12) % 12);
          expect(note.beat + note.length).toBeLessThanOrEqual(16);
        }
      }
    }
  });
  it('A minor runs A, F, C, G', () => {
    expect(starterChords(9, 1).map((n) => n.note % 12)).toEqual([9, 5, 0, 7]);
    expect(degreeNote(9, 1, 7, 48)).toBe(69);
    expect(noteRows(9, 1, 36, SCALES)).toEqual([57, 55, 53, 52, 50, 48, 47, 45]);
  });
});

describe('MIDI', () => {
  it('reads note on and off, and nothing else', () => {
    expect(parseMidi([0x93, 60, 127])).toEqual({ on: true, note: 60, velocity: 1 });
    expect(parseMidi([0x90, 60, 0]).on).toBe(false);
    expect(parseMidi([0x80, 60, 64]).on).toBe(false);
    expect(parseMidi([0xb0, 1, 2])).toBeNull();
  });
  it('listens to inputs and says when the browser cannot', async () => {
    const input = { name: 'Pads', onmidimessage: null };
    const access = { inputs: new Map([['1', input]]), onstatechange: null };
    const heard = [];
    const ports = await openMidi((n) => heard.push(n.note), {
      requestMIDIAccess: async () => access,
    });
    input.onmidimessage({ data: [0x90, 37, 100] });
    expect(heard).toEqual([37]);
    expect(ports.names()).toEqual(['Pads']);
    ports.close();
    expect(input.onmidimessage).toBeNull();
    expect(midiAvailable({})).toBe(false);
    await expect(openMidi(() => {}, {})).rejects.toThrow('cannot read a MIDI keyboard');
  });
});

describe('the committed WebAssembly module', () => {
  const load = async () =>
    instantiate(
      await WebAssembly.compile(
        readFileSync(join(process.cwd(), 'src/studio-next/instruments/sattari-inst.wasm'))
      )
    );

  it('plays a starting pattern', async () => {
    const x = await load();
    const inst = createInstrument(x, TYPE.pads, 48000);
    const commands = beatCommands(styleGrid(0, 1), 1).map((c) => [0, ...c]);
    const { left, latency } = render(x, inst, commands, 48000);
    expect(latency).toBe(48);
    expect(left.some((v) => Math.abs(v) > 0.2)).toBe(true);
    expect(left.every((v) => Math.abs(v) <= 0.8913)).toBe(true);
  });
  it(
    'the page makes the same pattern as the engine style command',
    { timeout: 60000 },
    async () => {
      const x = await load();
      for (let style = 0; style < STYLE_NAMES.length; style += 1) {
        const a = createInstrument(x, TYPE.pads, 48000);
        const b = createInstrument(x, TYPE.pads, 48000);
        send(x, a, beatCommands(styleGrid(style, 1), 1));
        send(x, b, [command(CMD.STYLE, 0, style)]);
        expect(render(x, a, [], 24000).left).toEqual(render(x, b, [], 24000).left);
        // Each pad instrument holds three kits (about 14 MB): give them back.
        x.sat_inst_destroy(a);
        x.sat_inst_destroy(b);
      }
    }
  );
  it('finds slices in generated clicks', async () => {
    const x = await load();
    const mono = new Float32Array(48000);
    for (const at of [1000, 13000, 25000, 37000])
      for (let i = 0; i < 2000; i += 1) mono[at + i] = Math.exp(-i / 300) * Math.sin(i / 3);
    const found = findSlices(x, mono, 48000);
    expect(found).toHaveLength(4);
    found.forEach((frame, i) => expect(Math.abs(frame - (1000 + i * 12000))).toBeLessThan(100));
    expect(slicesToPads(found)[3]).toEqual({ start: found[3], end: 0 });
    expect(stepCommand(1, 2, 3, 0.5)).toEqual([CMD.STEP, 1, 194, 0.5, 1, 0]);
    expect(emptyGrid()).toHaveLength(16);
  });
});
