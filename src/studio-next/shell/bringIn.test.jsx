// @vitest-environment jsdom
// The tempo on Bring in a song is shown as a guess, with the near ones a press away.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BringIn, tempoChoices } from './BringIn.jsx';
import { guess } from './audioFiles.js';

afterEach(cleanup);

describe('the tempo of a brought-in song', () => {
  it('offers half, double and a second candidate, where a project can have them', () => {
    expect(tempoChoices({ bpm: 128, bpm2: 96 }).map((c) => c.bpm)).toEqual([64, 96, 128]);
    expect(tempoChoices({ bpm: 70 }).map((c) => c.bpm)).toEqual([70, 140]);
    expect(tempoChoices({ bpm: null })).toEqual([]);
  });

  it('makes the project at the one pressed, and leaves the files as they were', async () => {
    const onMake = vi.fn();
    const file = { name: 'a.wav', type: 'audio/wav' };
    const audio = { name: 'a.wav', stem: 'oth', data: new Float32Array(4), seconds: 1 };
    render(
      <BringIn
        host={{}}
        dropped={[file]}
        onTaken={() => {}}
        onBack={() => {}}
        onMake={onMake}
        read={async () => audio}
        look={() => ({ bpm: 90, bpm2: 120, tonic: null, mode: null })}
      />
    );
    const other = await screen.findByRole('switch', { name: 'Or: 120' });
    await act(async () => {
      fireEvent.click(other);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make the project' }));
    });
    expect(onMake.mock.calls[0][0][0].data).toBe(audio.data);
    expect(onMake.mock.calls[0][1].bpm).toBe(120);
  });
});

describe('the guess', () => {
  const file = (stem, level, sides = null) => ({
    stem,
    data: new Float32Array(4800).fill(level),
    sides,
  });

  it('hears the files together for the tempo, and rounds what comes back', async () => {
    let heard;
    const found = await guess([file('drm', 0.25), file('bas', 0.5)], {
      analyze: async (buffer) => {
        heard = [buffer.numberOfChannels, buffer.getChannelData(0)[0]];
        return { bpm: 127.6, secondBpm: 85.1, key: 'A minor' };
      },
    });
    expect(heard).toEqual([1, 0.75]);
    expect(found).toMatchObject({ bpm: 128, bpm2: 85 });
  });

  it('gives no tempo, and still opens, when the analysis cannot run', async () => {
    const found = await guess([file('oth', 0)], {
      analyze: () => Promise.reject(new Error('no worker')),
    });
    expect(found).toMatchObject({ bpm: null, bpm2: null });
  });
});
