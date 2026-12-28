// @vitest-environment node
// The song as arranged, down to the samples: Make's blocks through the real instruments, and
// recorded takes, each where Arrange puts it and nowhere else.
/* global process */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { instantiate } from '../instruments/instrumentRuntime.js';
import { renderSources } from '../mix/makeSources.js';
import { songSources } from '../mix/songSources.js';
import { emptyCells } from '../make/project.js';
import { addTake, newTrack } from '../record/takes.js';
import { newDocument, toMake } from '../shell/document.js';
import { arrangedSong } from './arranged.js';
import * as edit from './model.js';
import { fromShell, toShell } from './shellProject.js';

const x = instantiate(
  new WebAssembly.Module(
    readFileSync(join(process.cwd(), 'src/studio-next/instruments/sattari-inst.wasm'))
  )
);
const RATE = 48000;
const BPM = 96; // 30,000 samples a beat, so every place is a whole number
const BEAT = (RATE * 60) / BPM;
const BAR = 4 * BEAT;

// A song of one kick on beat 1 of a one-bar beat, and one take in bar 3: a click on its
// first sample.
function song() {
  const doc = newDocument({ id: 'p', name: 'Project 1', now: 0, beat: true });
  doc.tempoMap = [{ beat: 0, bpm: BPM }];
  const [beat, ...others] = doc.make.tracks;
  const cells = emptyCells();
  cells[0][0] = { v: 1 };
  doc.make.tracks = [
    { ...beat, variations: [{ ...beat.variations[0], bars: 1, cells }], chain: [0] },
    ...others.map((t) => ({ ...t, notes: [], bars: 1 })),
  ];
  const take = { audio: 'a', from: 3, to: 4, skip: 0, shift: 0, peaks: [1] };
  doc.record = { beat: true, tracks: [addTake(newTrack('voice-1', 'voice', 'Voice'), take)] };
  return doc;
}
const click = () => {
  const data = new Float32Array(BAR);
  data.fill(0.5, BAR / 4, BAR / 4 + 100); // beat 2 of its bar
  return data;
};
const sound = (doc, buffers = new Map([['a', click()]])) => {
  const arranged = arrangedSong(doc);
  const made = renderSources(x, toMake(doc), RATE, arranged);
  return songSources(made, doc.record, buffers, { bpm: BPM, rate: RATE, arranged });
};
const change = (doc, fn) => {
  const { project } = fromShell(doc);
  return toShell(doc, project, fn(project));
};
/** The first sample of each sound: louder than a hair after a quiet tenth of a second. */
const starts = (data) => {
  const out = [];
  let quiet = Infinity;
  for (let i = 0; i < data.length; i += 1) {
    if (Math.abs(data[i]) > 1e-4) {
      if (quiet > RATE / 10) out.push(i);
      quiet = 0;
    } else quiet += 1;
  }
  return out;
};

describe('the song as arranged', () => {
  it('says nothing has changed for an untouched project', () => {
    expect(arrangedSong(song())).toMatchObject({ edited: false, make: {}, takes: {}, beats: 12 });
  });

  it('plays a moved Make block at its new place, to the sample, and not at the old', () => {
    const before = sound(song()).beat;
    const [first] = starts(before.l);
    expect(starts(before.l)).toEqual([first, first + BAR, first + 2 * BAR]);
    // The pattern cut to its first bar and moved to bar 2 and a beat.
    let doc = change(song(), (p) => edit.trimBlock(p, 'make:beat:0', 'end', 4, () => null));
    doc = change(doc, (p) => edit.moveBlocks(p, new Set(['make:beat:0']), 5, 0));
    const after = sound(doc).beat;
    expect(starts(after.l)).toEqual([first + 5 * BEAT]);
    expect(after.l.slice(5 * BEAT, 5 * BEAT + BEAT)).toEqual(before.l.slice(0, BEAT));
  });

  it('plays a moved take at its new place, and not at the old', () => {
    const before = sound(song())['voice-1'];
    expect(starts(before.l)).toEqual([2 * BAR + BEAT]);
    const doc = change(song(), (p) => edit.moveBlocks(p, new Set(['record:voice-1:0']), -3, 0));
    const after = sound(doc)['voice-1'];
    expect(starts(after.l)).toEqual([2 * BAR + BEAT - 3 * BEAT]);
  });

  it('is silent where a block was deleted, and still has the strip', () => {
    const doc = change(song(), (p) =>
      edit.deleteBlocks(p, new Set(['record:voice-1:0', 'make:beat:0']))
    );
    const out = sound(doc);
    expect(starts(out['voice-1'].l)).toEqual([]);
    expect(starts(out.beat.l)).toEqual([]);
  });

  it('changes nothing by cutting a block in two', () => {
    const before = sound(song())['voice-1'];
    const doc = change(song(), (p) => edit.splitBlocks(p, new Set(['record:voice-1:0']), 9));
    expect(arrangedSong(doc).takes['voice-1']).toHaveLength(2);
    expect(sound(doc)['voice-1'].l).toEqual(before.l);
  });

  it('keeps both sides of a stereo take', () => {
    const right = click().map((v) => v / 2);
    const out = sound(song(), new Map([['a', [click(), right]]]))['voice-1'];
    expect(out.l[2 * BAR + BEAT + 50]).toBeCloseTo(0.5 * 1, 5);
    expect(out.r[2 * BAR + BEAT + 50]).toBeCloseTo(0.25, 5);
  });
});
