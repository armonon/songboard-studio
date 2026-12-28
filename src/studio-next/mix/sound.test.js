import { describe, expect, it, vi } from 'vitest';
import { createPlayer } from './sound.js';

const fake = (log, name) => () =>
  Promise.resolve(
    Object.fromEntries(
      ['load', 'setPlan', 'play', 'stop', 'loop', 'dispose'].map((call) => [
        call,
        () => log.push(`${name} ${call}`),
      ])
    )
  );
const rack = { key: 'a', type: 1, params: {} };
const plan = (racks) => ({
  bpm: 100,
  masterDb: 0,
  tracks: [{ id: 't', levelDb: 0, pan: 0, audible: true, racks: Array(racks).fill(rack) }],
});

describe('what Mix plays through', () => {
  it('is the engine', async () => {
    const log = [];
    const player = await createPlayer(
      { sampleRate: 48000 },
      { engine: fake(log, 'engine'), core: fake(log, 'core') }
    );
    player.setPlan(plan(8));
    await player.play(0);
    expect(player.kind).toBe('engine');
    expect(log).toEqual(['engine setPlan', 'engine play']);
  });

  it('is the mix core when the engine cannot start', async () => {
    const log = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const player = await createPlayer(
      { sampleRate: 48000 },
      { engine: () => Promise.reject(new Error('no')), core: fake(log, 'core') }
    );
    await player.play(0);
    expect(player.kind).toBe('core');
    expect(log).toEqual(['core play']);
  });

  it('moves to the mix core for more effects than a track has slots', async () => {
    const log = [];
    const player = await createPlayer(
      { sampleRate: 48000 },
      { engine: fake(log, 'engine'), core: fake(log, 'core') }
    );
    player.load({});
    player.loop(true);
    player.setPlan(plan(9));
    await player.play(0);
    expect(player.kind).toBe('core');
    expect(log).toEqual([
      'engine load',
      'engine loop',
      'engine stop',
      'engine dispose',
      'core load',
      'core setPlan',
      'core loop',
      'core play',
    ]);
  });
});
