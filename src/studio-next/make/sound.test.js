// The plain sound's state messages, with the worklet stood in for.
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createInstrumentSound } from './sound.js';

describe('the instruments’ state', () => {
  it('drops what was on its way before the latest transport change', async () => {
    let post;
    const sent = [];
    const sound = await createInstrumentSound(
      { resume: async () => {} },
      {
        library: async () => ({}),
        host: async (context, library, onState) => {
          post = onState;
          return { latency: 0, send() {}, transport: (change) => sent.push(change) };
        },
      }
    );
    const heard = [];
    sound.subscribe((message) => heard.push(message));
    sound.transport({ playing: false });
    sound.transport({ playing: true, countIn: 4 });
    const [before, after] = sent.map((change) => change.seq);
    // Posted by the worklet before it had the count-in: it must not be believed.
    post({ type: 'state', seq: before, playing: false, counting: 0 });
    expect(heard).toEqual([]);
    post({ type: 'state', seq: after, playing: true, counting: 3.9 });
    post({ type: 'played', tag: 1 });
    expect(heard.map((m) => m.type)).toEqual(['state', 'played']);
  });
});
