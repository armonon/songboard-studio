// @vitest-environment node
// The voice sounds, the Auto Pitch switch and the key they follow.
import { describe, expect, it } from 'vitest';
import { newDocument } from '../shell/document.js';
import { EFFECTS, speedMs } from '../mix/effects.js';
import { buildPlan } from '../mix/plan.js';
import { engineHas } from '../mix/engineHas.js';
import { W } from '../mock/words.js';
import { RACK } from '../engine/engineProtocol.js';
import catalog from '../fx/catalog.json';
import { autoPitchOn, chainOf, soundOf, withAutoPitch, withSound } from './project.js';
import { SOUNDS, soundChain } from './sounds.js';

const PITCH = catalog.find((t) => t.id === 'autopitch');
const session = (chain, pitchKey = { tonic: 9, mode: 'minor' }) => ({
  tempo: 92,
  pitchKey,
  master: { level: 0 },
  tracks: [{ id: 'v', level: 0, pan: 0, mute: false, solo: false, chain }],
});
const tuneRack = (s) => buildPlan(s).tracks[0].racks.find((r) => r.type === PITCH.type);
const value = (rack, id) => rack.params[PITCH.params.findIndex((p) => p.id === id)];

describe('voice sounds', () => {
  it('are the six the picture names, each built from effects that exist', () => {
    expect(SOUNDS.map((s) => s.name)).toEqual([
      W.cleanVocal,
      W.warmVocal,
      W.brightVocal,
      W.bigRoom,
      W.telephone,
      W.noEffects,
    ]);
    for (const s of SOUNDS) {
      const chain = soundChain(s.id);
      expect(chain.every((e) => EFFECTS[e.fx] && e.from === s.id)).toBe(true);
      // Every value lands inside its control's range.
      for (const rack of buildPlan(session(chain)).tracks[0].racks) {
        const info = catalog.find((t) => t.type === rack.type);
        for (const [index, v] of Object.entries(rack.params)) {
          const p = info.params[index];
          expect(v, `${s.id} ${info.id} ${p.id}`).toBeGreaterThanOrEqual(p.min);
          expect(v).toBeLessThanOrEqual(p.max);
        }
      }
      expect(chain.length).toBeLessThanOrEqual(8); // the engine's slots
    }
    expect(soundChain('clean').map((e) => EFFECTS[e.fx].name)).toEqual(
      W.cleanVocalHint.split(', ')
    );
  });

  it('give Telephone its cuts, and no other sound any', () => {
    const eq = catalog.find((t) => t.id === 'eq');
    const hpf = eq.params.findIndex((p) => p.id === 'hpf');
    const cuts = (id) =>
      buildPlan(session(soundChain(id)))
        .tracks[0].racks.filter((r) => r.key.endsWith(':eq'))
        .map((r) => r.params[hpf]);
    expect(cuts('telephone')).toEqual([400]);
    expect(cuts('clean')).toEqual([undefined]);
  });
});

describe('Auto Pitch', () => {
  it('follows the project’s key, and is left out when there is none', () => {
    const chain = soundChain('clean');
    const rack = tuneRack(session(chain));
    expect([value(rack, 'key'), value(rack, 'scale'), value(rack, 'amount')]).toEqual([9, 1, 70]);
    expect(value(rack, 'delay')).toBe(0);
    expect(value(tuneRack(session(chain, { tonic: 3, mode: 'major' })), 'scale')).toBe(0);
    expect(tuneRack(session(chain, null))).toBeUndefined();
  });

  it('has Speed from nearly at once to slow', () => {
    expect(speedMs(100)).toBe(0);
    expect(speedMs(88)).toBeCloseTo(2.88, 2);
    expect(speedMs(0)).toBe(200);
  });

  it('keeps its switch and settings when the sound changes', () => {
    let doc = withSound(newDocument({ id: 'p', name: 'Song' }), 'take', 'clean');
    doc = withAutoPitch(doc, 'take', false);
    doc = withSound(doc, 'take', 'room');
    expect(soundOf(doc, 'take')).toBe('room');
    expect(autoPitchOn(doc, 'take')).toBe(false);
    doc = withSound(doc, 'take', 'none');
    expect(chainOf(doc, 'take')).toEqual([]);
    expect(soundOf(doc, 'take')).toBe('none');
  });

  it('can be switched on for a chain that has none, after Clean up', () => {
    const doc = withAutoPitch(newDocument({ id: 'p', name: 'Song' }), 'take', true);
    expect(chainOf(doc, 'take').map((e) => e.fx)).toEqual(['autoPitch']);
    expect(soundOf(doc, 'take')).toBe(null);
    expect(
      withAutoPitch(newDocument({ id: 'p', name: 'Song' }), 'take', false).mix
    ).toBeUndefined();
  });

  it('is played by the mix core until the engine lists it', () => {
    const plan = buildPlan(session(soundChain('clean')));
    expect(engineHas(plan)).toBe(Object.values(RACK).includes(PITCH.type));
    expect(engineHas(buildPlan(session(soundChain('none'))))).toBe(true);
  });
});
