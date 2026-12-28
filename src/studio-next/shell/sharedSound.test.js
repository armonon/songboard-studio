// Which sound plays: the engine's, or the plain one for what needs two banks of pads.
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { newProject } from '../make/project.js';
import { createSharedSound, engineCanRun } from './sharedSound.js';

function fake(name, log) {
  const listeners = new Set();
  return {
    latency: 0,
    outputDelay: () => 0,
    rig: name,
    apply: () => log.push(`${name} apply`),
    transport: (change) => log.push(`${name} playing ${change.playing}`),
    sample: () => log.push(`${name} sample`),
    press: () => 1,
    release: () => 2,
    subscribe: (fn) => listeners.add(fn),
    say: (message) => listeners.forEach((fn) => fn(message)),
  };
}
const chopped = () => {
  const project = newProject();
  const slices = [{ start: 0, end: 1 }];
  return {
    ...project,
    tracks: [...project.tracks, { ...project.tracks[0], id: 'beat2', slices }],
  };
};

describe('the shared sound', () => {
  it('goes to the plain sound for a chopped beat beside a beat, and back', async () => {
    const log = [];
    const engine = fake('engine', log);
    const web = fake('web', log);
    const sound = await createSharedSound({}, engine, async () => web);
    const heard = [];
    sound.subscribe((m) => heard.push(m));
    sound.apply(newProject());
    expect(sound.rig).toBe('engine');
    sound.sample('track', 48000, []);
    sound.apply(chopped());
    await Promise.resolve();
    await Promise.resolve();
    expect(sound.rig).toBeNull();
    expect(log.slice(-3)).toEqual(['engine playing false', 'web sample', 'web apply']);
    engine.say('from the engine');
    web.say('from the web');
    expect(heard).toEqual(['from the web']);
    sound.apply(newProject());
    expect(sound.rig).toBe('engine');
  });

  it('needs an isolated page with worklets, and can be turned off', () => {
    const context = { audioWorklet: {} };
    const scope = (value, crossOriginIsolated = true) => ({
      crossOriginIsolated,
      localStorage: { getItem: () => value },
    });
    expect(engineCanRun(context, scope(null))).toBe(true);
    expect(engineCanRun(context, scope('web'))).toBe(false);
    expect(engineCanRun(context, scope(null, false))).toBe(false);
    expect(engineCanRun({}, scope(null))).toBe(false);
  });
});
