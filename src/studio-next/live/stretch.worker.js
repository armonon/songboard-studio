// Render changed sources away from the callback. One stereo stem at a time
// keeps the fixed WASM heap independent of the number of channels on stage.
import { keepHits, lockDrums, restoreAttacks } from './transients.js';
import url from './sattari-deck.wasm?url';
import { instantiate } from '../instruments/instrumentRuntime.js';

self.onmessage = async ({ data: { channels, bpm, target, pitch, rate, treatment } }) => {
  try {
    const finish = (data) => {
      const out =
        treatment?.grid == null
          ? data
          : lockDrums(
              data,
              rate,
              target,
              (treatment.grid * bpm) / target,
              treatment.natural ? 'natural' : treatment.compact === true
            );
      self.postMessage(
        { out },
        out.map((a) => a.buffer)
      );
    };
    if (!pitch && bpm === target) {
      finish(channels);
      return;
    }
    const x = instantiate(await WebAssembly.compileStreaming(fetch(url)));
    const d = x.sat_deck_create();
    if (!x.sat_deck_prepare(d, rate, 128, 0, 2)) throw Error('Player could not start');
    const n = channels[0].length;
    const ptr = x.sat_deck_source_alloc(d, 4, channels.length, n, rate);
    if (!ptr) throw Error('This stem is too long for a key or tempo change.');
    const heap = new Float32Array(x.memory.buffer);
    channels.forEach((v, i) => heap.set(v, (ptr >> 2) + n * i));
    x.sat_deck_map_set(d, 0, 0, 0, bpm);
    x.sat_deck_command(d, 5, pitch, 0);
    // The player advances during its own warmup. Start a quarter second early
    // and discard exactly that interval, regardless of the pitch-dependent latency.
    x.sat_deck_command(d, 1, -target / 240, 0);
    const delay = rate / 4,
      length = Math.round((n * bpm) / target);
    const left = x.sat_deck_buffer_create(128),
      right = x.sat_deck_buffer_create(128);
    const out = [new Float32Array(length), new Float32Array(length)];
    for (let at = -delay; at < length; at += 128) {
      x.sat_deck_process(d, left, right, 128, target);
      const begin = Math.max(0, -at),
        end = Math.min(128, length - at);
      if (end <= begin) continue;
      for (let c = 0; c < 2; c++) {
        const src = (c ? right : left) >> 2;
        out[c].set(heap.subarray(src + begin, src + end), at + begin);
      }
    }
    x.sat_deck_destroy(d);
    if (treatment?.attack)
      restoreAttacks(channels, out, rate, target / bpm, pitch, treatment.focused);
    // Recorded takes without this field keep the sound they were played with.
    if (treatment?.hits) keepHits(channels, out, rate, target / bpm, pitch);
    finish(out);
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
