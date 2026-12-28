// A Make track changed in Arrange is played on Record as rendered audio on the takes' track.
// It has to be as loud as its instrument played live, and "The music" has to still turn it.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDirectEngine } from '../engine/directEngine.js';
import { instantiate } from '../instruments/instrumentRuntime.js';
import { renderSources } from '../mix/makeSources.js';
import { createEngineSound, TRACKS } from '../make/engineSound.js';
import { addNotes, beatLoopBeats, newProject, toggleStep } from '../make/project.js';
import { block } from '../timeline/model.js';
import { arrangedItems, asBuffer } from './arrangedPlay.js';
import { createRigRecorder } from './engineRig.js';

const SR = 48000;
const BEATS = 16;
const bytes = (path) => readFileSync(new URL(path, import.meta.url));
const engineBytes = bytes('../engine/sattari-engine.wasm');
const instruments = new WebAssembly.Module(bytes('../instruments/sattari-inst.wasm'));

const notes = (ids) => ids.map((note, beat) => ({ note, beat, length: 0.8, velocity: 0.8 }));
const project = (() => {
  let p = toggleStep(toggleStep(newProject(), 'beat', 0, 0, 0), 'beat', 0, 1, 4);
  p = addNotes(p, 'bass', notes([36, 36, 43, 41]));
  return addNotes(p, 'keys', notes([60, 64, 67, 64]));
})();
const BPM = project.tempo;
/** The project with every other track emptied. */
const only = (id) => ({
  ...project,
  tracks: project.tracks.map((t) =>
    t.id === id
      ? t
      : t.kind === 'notes'
        ? { ...t, notes: [] }
        : { ...t, variations: t.variations.map((v) => ({ ...v, cells: v.cells.map(() => []) })) }
  ),
});

async function rig() {
  vi.useFakeTimers();
  const engine = await createDirectEngine(engineBytes, { sampleRate: SR, tracks: TRACKS });
  const host = {
    ...engine,
    node: { connect() {} },
    loadPadAudio: (instrument, slot, channels, rate) =>
      engine.post({ type: 'padSource', instrument, slot, channels, rate }),
  };
  const context = { sampleRate: SR, destination: {}, resume: async () => {} };
  const x = instantiate(instruments);
  const sound = await createEngineSound(context, {
    host: async () => host,
    library: async () => ({ x }),
  });
  const under = { state: { timing: { ms: null } }, subscribe: () => () => {} };
  const recorder = createRigRecorder(context, sound.rig, { recorder: () => under });
  /** Both sides of the whole stretch, and its level in dB. */
  const level = () => {
    sound.transport({ playing: true, bpm: BPM, rewind: true });
    let sum = 0;
    let count = 0;
    for (let i = 0; i < Math.round((BEATS * 60 * 100) / BPM); i += 1) {
      for (const side of engine.render(480)) {
        for (const v of side) sum += v * v;
        count += side.length;
      }
      vi.advanceTimersByTime(10);
    }
    sound.transport({ playing: false });
    for (let i = 0; i < 200; i += 1) engine.render(480);
    return 10 * Math.log10(sum / count);
  };
  return { x, sound, recorder, level };
}

afterEach(() => vi.useRealTimers());

describe('a changed Make track on Record', () => {
  for (const id of ['beat', 'bass', 'keys'])
    it(`${id}: as loud as live within 0.5 dB, and "The music" turns it`, async () => {
      const r = await rig();
      r.sound.apply(only(id));
      const live = r.level();

      r.sound.apply(only('none'));
      // One block repeating the track's own pattern, as Arrange has it before it is cut.
      const track = project.tracks.find((t) => t.id === id);
      const repeat = track.kind === 'beat' ? beatLoopBeats(track) : track.bars * 4;
      const blocks = [block({ id: 'a', start: 0, length: BEATS, repeat, sourceId: 'make' })];
      const sources = renderSources(r.x, project, SR, { beats: BEATS, make: { [id]: blocks } });
      const song = { sounds: { [id]: asBuffer(sources[id]) }, version: 1 };
      await r.recorder.play(arrangedItems(song, [id], { from: 0, end: BEATS, bpm: BPM }));
      const rendered = r.level();
      console.warn(`${id}: live ${live.toFixed(2)} dB, rendered ${rendered.toFixed(2)} dB`);
      expect(live).toBeGreaterThan(-60);
      expect(Math.abs(rendered - live)).toBeLessThan(0.5);

      r.sound.levels({ music: 50 });
      expect(rendered - r.level()).toBeCloseTo(6.02, 0);
      r.sound.close();
    }, 120000);
});
