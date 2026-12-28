// Make without a browser: the model, what it sends the instruments (heard through the real
// WebAssembly module), and the words on every state of the screen.
/* global process */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { instantiate } from '../instruments/instrumentRuntime.js';
import { isGlossaryText, wordPatterns } from '../mock/words.js';
import { MakeScreen } from './MakeScreen.jsx';
import { cutStarts, findHits } from './chop.js';
import { renderProject, wavBytes } from './exportMake.js';
import { pictureProps } from './pictures.js';
import * as P from './project.js';
import { PENDING } from '../shell/words.js';

const x = instantiate(
  new WebAssembly.Module(
    readFileSync(path.join(process.cwd(), 'src/studio-next/instruments/sattari-inst.wasm'))
  )
);
const empty = () => {
  const project = P.newProject({ tempo: 120 });
  project.swing = 50;
  return P.clearNotes(P.clearNotes(P.clearVariation(project, 'beat'), 'bass'), 'keys');
};
/** Where the loudness jumps up: the starts of hits. */
function onsets(data, rate) {
  const block = 64;
  const found = [];
  let last = -1e9;
  for (let i = 0; i + block <= data.length; i += block) {
    let now = 0;
    for (let k = i; k < i + block; k += 1) now = Math.max(now, Math.abs(data[k]));
    let before = 0;
    for (let k = Math.max(0, i - block * 8); k < i; k += 1)
      before = Math.max(before, Math.abs(data[k]));
    if (now > 0.02 && now > before * 3 && i - last > rate * 0.05) {
      let k = i;
      while (Math.abs(data[k]) <= 0.002) k += 1;
      found.push(k);
      last = i;
    }
  }
  return found;
}

describe('a beat from empty', () => {
  it('is four bars, exported with every hit on its step', () => {
    let project = P.setBars(empty(), 'beat', 4);
    for (let bar = 0; bar < 4; bar += 1)
      for (const step of [0, 4, 8, 12])
        project = P.toggleStep(project, 'beat', 0, step % 8 ? 1 : 0, bar * 16 + step);
    const out = renderProject(x, project, { tail: 0.5 });
    expect(out.beats).toBe(16);
    expect(out.left.length).toBe(48000 * 8.5);
    const found = onsets(out.left, 48000);
    expect(found.length).toBe(16);
    found.forEach((at, i) => expect(Math.abs(at - i * 24000)).toBeLessThan(96));
    const wav = wavBytes(out);
    expect(wav.byteLength).toBe(44 + out.left.length * 6);
    expect(new TextDecoder().decode(new Uint8Array(wav, 0, 4))).toBe('RIFF');
  }, 60000);

  it('keeps the played time of a recorded pad until Tidy timing', () => {
    // 90 ms late on beat 2 at 120 BPM.
    let project = P.recordHit(empty(), 'beat', 0, 1.18, 0.9);
    const cell = () => P.trackOf(project, 'beat').variations[0].cells[0][5];
    expect(cell()).toMatchObject({ off: -0.07, played: -0.07 });
    let found = onsets(renderProject(x, project).left, 48000);
    expect(Math.abs(found[0] - 1.18 * 24000)).toBeLessThan(96);
    expect(P.isLoose(project, 'beat')).toBe(true);
    project = P.tidy(project, 'beat');
    expect(cell()).toMatchObject({ off: 0, played: -0.07 });
    found = onsets(renderProject(x, project).left, 48000);
    expect(Math.abs(found[0] - 1.25 * 24000)).toBeLessThan(96);
  }, 60000);

  it('plays variations in turn, each at its own length', () => {
    let project = P.toggleStep(empty(), 'beat', 0, 0, 0);
    project = P.toggleStep(project, 'beat', 1, 1, 4);
    project = P.toggleInChain(project, 'beat', 1);
    expect(P.loopBeats(project)).toBe(16);
    const found = onsets(renderProject(x, project).left, 48000);
    expect(found.map((at) => Math.round(at / 24000))).toEqual([0, 9]);
  }, 60000);
});

describe('notes in the project key', () => {
  it('locks to the key, helps with chords and follows a key change', () => {
    let project = P.newProject();
    expect(P.trackOf(project, 'keys').notes).toEqual([]);
    project = P.addNotes(project, 'keys', P.starterNotes(project, 'keys'));
    expect(P.spell(project, 61)).toEqual([60]);
    expect(P.spell({ ...project, chords: true }, 57)).toEqual([57, 60, 64]);
    expect(P.noteRows(project, P.trackOf(project, 'keys'))).toHaveLength(15);
    expect(P.noteRows({ ...project, scaleLock: false }, P.trackOf(project, 'keys'))).toHaveLength(
      25
    );
    const moved = P.setKey(project, 0, 'major');
    for (const note of P.trackOf(moved, 'keys').notes) expect(P.inKey(note.note, 0, 0)).toBe(true);
    expect(P.trackOf(moved, 'keys').notes).toHaveLength(P.trackOf(project, 'keys').notes.length);
  });

  it('moves recorded notes onto the grid only when asked, and remembers them', () => {
    let project = P.addNotes(empty(), 'keys', [
      { note: 57, beat: 1.07, length: 0.62, velocity: 0.8 },
    ]);
    project = P.tidy(project, 'keys');
    expect(P.trackOf(project, 'keys').notes[0]).toMatchObject({
      beat: 1,
      length: 0.5,
      played: { beat: 1.07, length: 0.62 },
    });
    expect(P.tidy({ ...project, snap: 0 }, 'keys').tracks).toBe(project.tracks);
  });

  it('undoes one drag as one change', () => {
    let h = P.startHistory(empty());
    for (const v of [0.4, 0.5, 0.6]) h = P.change(h, P.setHardness(h.now, 'beat', 0, 0, 0, v), 'a');
    expect(h.past).toHaveLength(1);
    expect(P.trackOf(P.undo(h).now, 'beat').variations[0].cells[0][0]).toBeNull();
  });
});

describe('chopping', () => {
  it('cuts by hits, beats and even parts, never more than asked', () => {
    const rate = 48000;
    const mono = new Float32Array(rate * 4);
    for (let hit = 0; hit < 8; hit += 1)
      for (let i = 0; i < 2000; i += 1)
        mono[hit * 24000 + 100 + i] = Math.sin(i / 3) * Math.exp(-i / 400);
    const base = { pieces: 16, from: 0, to: mono.length, rate, bpm: 120 };
    const byHits = cutStarts({ ...base, by: 'hits', hits: findHits(x, mono, rate) });
    expect(byHits.length).toBeGreaterThanOrEqual(8);
    expect(byHits.length).toBeLessThanOrEqual(9);
    expect(byHits[0]).toBe(0);
    expect(cutStarts({ ...base, by: 'beats' })).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => i * 24000)
    );
    expect(cutStarts({ ...base, by: 'even', pieces: 4 })).toEqual([0, 48000, 96000, 144000]);
  });
});

describe('a chopped beat', () => {
  it('is in the exported file', () => {
    const data = new Float32Array(48000).map((_, i) => (i < 4000 ? Math.sin(i / 3) * 0.5 : 0));
    const made = {
      ...P.trackOf(empty(), 'beat'),
      id: 'beat2',
      slices: [{ start: 0, end: 48000 }],
      sample: { name: 'a', rate: 48000, channels: [data] },
    };
    let project = empty();
    project = P.toggleStep({ ...project, tracks: [...project.tracks, made] }, 'beat2', 0, 0, 4);
    const found = onsets(renderProject(x, project).left, 48000);
    // Its two bars come round twice in the four-bar loop of the silent bass and keys.
    expect(found.map((at) => Math.round(at / 24000))).toEqual([1, 9]);
  }, 60000);
});

describe('the words on the screen', () => {
  const patterns = [...wordPatterns(), ...Object.values(PENDING).map((w) => new RegExp(`^${w}$`))];
  const isWords = (text) => {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (isGlossaryText(trimmed, patterns)) return true;
    for (let at = trimmed.indexOf(' '); at > -1; at = trimmed.indexOf(' ', at + 1))
      if (isGlossaryText(trimmed.slice(0, at), patterns) && isWords(trimmed.slice(at + 1)))
        return true;
    return false;
  };

  it.each(['make_pads', 'make_how-hard', 'make_empty', 'make_notes', 'make_no-midi', 'make_chop'])(
    '%s shows only words from the words file and names every control',
    async (name) => {
      const { container: holder } = render(<MakeScreen {...await pictureProps(name)} />);
      const stray = [];
      const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (!node.parentElement.closest('[data-made-up]') && !isWords(node.textContent))
          stray.push(node.textContent);
      for (const el of holder.querySelectorAll('*'))
        for (const attr of ['aria-label', 'aria-valuetext', 'placeholder', 'title'])
          if (el.getAttribute(attr) && !isWords(el.getAttribute(attr)))
            stray.push(el.getAttribute(attr));
      expect(stray).toEqual([]);
      const nameless = [...holder.querySelectorAll('button, [role="slider"]')].filter(
        (c) => !(c.getAttribute('aria-label') || c.textContent).trim()
      );
      expect(nameless.map((c) => c.outerHTML.slice(0, 100))).toEqual([]);
      cleanup();
    }
  );
});
