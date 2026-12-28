// @vitest-environment jsdom
// A guitar track with an amp in its chain, in Mix: it loads from a saved project, is drawn with
// its own controls, plays, and exports. The sound is the mix core's (what the Mix worklet runs
// and what export renders when the engine does not list an effect); the guitar is generated
// plucked strings, not a recording, and nothing here was listened to.
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportSong } from '../export/exportSong.js';
import { readWav } from '../export/wav.js';
import { instantiateFx } from '../fx/fxModule.js';
import { ChainFold } from '../mix/ChainFold.jsx';
import { RATE, demoSession, demoSources } from '../mix/demoSong.js';
import { EFFECTS, effectsFor, newEffect } from '../mix/effects.js';
import { buildPlan } from '../mix/plan.js';
import { renderPlan } from '../mix/render.js';
import { fromMix, toMix } from '../mix/shellProject.js';
import { addTake, newTrack } from '../record/takes.js';
import { newDocument } from '../shell/document.js';
import { soundChain } from './guitarChain.js';
import { AMP_TYPE, CABINET_TYPE } from './guitarEffects.js';

vi.setConfig({ testTimeout: 240000 });
afterEach(cleanup);

let x;
beforeAll(() => {
  x = instantiateFx(new WebAssembly.Module(readFileSync('src/studio-next/fx/sattari-fx.wasm')));
});

const rms = (v) => Math.sqrt(v.reduce((s, q) => s + q * q, 0) / v.length);
const ampChain = () => soundChain('lead', (fx) => `g-${fx}`);

/** The demo song with the guitar's chain replaced. */
function withGuitarChain(chain) {
  const session = demoSession();
  session.tracks.find((t) => t.id === 'guitar').chain = chain;
  return session;
}

describe('an amp chain in Mix', () => {
  it('loads from a saved project as the chain that was set', () => {
    const track = addTake(newTrack('guitar-1', 'guitar', 'Guitar'), {
      from: 1,
      to: 5,
      audio: 'a1',
    });
    const doc = newDocument({ id: 'p', name: 'Song' });
    doc.record = { ...doc.record, tracks: [track] };
    doc.mix = { tracks: { 'guitar-1': { chain: ampChain() } } };
    const saved = JSON.parse(JSON.stringify(doc));
    const strip = toMix(saved).tracks.find((t) => t.id === 'guitar-1');
    expect(strip.stem).toBe('gtr');
    expect(strip.chain.map((e) => e.fx)).toEqual([
      'cleanUp',
      'tone',
      'amp',
      'cabinet',
      'echo',
      'reverb',
    ]);
    expect(strip.chain.find((e) => e.fx === 'amp').values).toMatchObject({
      amp: 2,
      gain: 6,
      level: 0,
    });
    // A change in Mix goes back into the project.
    const before = toMix(saved);
    const after = structuredClone(before);
    after.tracks.find((t) => t.id === 'guitar-1').chain.find((e) => e.fx === 'amp').values.gain = 8;
    expect(fromMix(saved, before, after).mix.tracks['guitar-1'].chain[2].values.gain).toBe(8);
  });

  it('offers Amp and Cabinet on a guitar track only', () => {
    const { tracks } = demoSession();
    for (const track of tracks) {
      const offered = effectsFor(track);
      expect(offered.includes('amp') && offered.includes('cabinet')).toBe(track.stem === 'gtr');
    }
    expect(newEffect('amp').values).toEqual(EFFECTS.amp.start);
  });

  it('is drawn with its own controls, and an unknown effect with its name and switch only', () => {
    const chain = [...ampChain(), { id: 'new', fx: 'fromLater', on: true, values: { amount: 50 } }];
    const track = withGuitarChain(chain).tracks.find((t) => t.id === 'guitar');
    const edits = [];
    const menus = [];
    const edit = (fn) => {
      const copy = structuredClone({ tracks: [track] });
      fn(copy);
      edits.push(copy.tracks[0].chain);
    };
    render(
      <ChainFold
        track={track}
        readings={{}}
        edit={edit}
        openMenu={(_, menu) => menus.push(menu)}
        onAdd={() => {}}
      />
    );
    const rows = screen.getAllByRole('listitem');
    const row = (name) =>
      rows.find((li) => within(li).queryByRole('switch', { name: new RegExp(name) }));
    const sliders = (li) =>
      within(li)
        .queryAllByRole('slider')
        .map((s) => s.getAttribute('aria-label'));

    const amp = row('Amp');
    expect(sliders(amp)).toEqual(['Gain', 'Level']);
    fireEvent.click(within(amp).getByRole('button', { name: /More/ }));
    expect(sliders(amp)).toEqual(['Gain', 'Level', 'Bright', 'Bass', 'Middle', 'Treble']);
    fireEvent.click(within(amp).getByRole('button', { name: /Amp: Lead/ }));
    expect(menus.at(-1).items.map((i) => i.text)).toEqual(['Clean', 'Crunch', 'Lead', 'Bass']);

    const cabinet = row('Cabinet');
    expect(sliders(cabinet)).toEqual([]);
    fireEvent.click(within(cabinet).getByRole('button', { name: /Cabinet: Big closed/ }));
    expect(menus.at(-1).items.map((i) => i.text)).toEqual([
      'Small open',
      'Two speakers',
      'Big closed',
      'Bass',
    ]);
    menus.at(-1).items[1].act();
    expect(edits.at(-1).find((e) => e.fx === 'cabinet').values.cabinet).toBe(1);

    const later = row('fromLater');
    expect(sliders(later)).toEqual([]);
    expect(within(later).queryByRole('button', { name: /More/ })).toBeNull();
    // No control anywhere is called Amount on the guitar's own effects.
    expect([...sliders(amp), ...sliders(cabinet)]).not.toContain('Amount');
  });

  it('plays: the plan holds the amp and its cabinet, and the sound is the amp’s', () => {
    const sources = demoSources(2);
    const only = { only: ['guitar'] };
    const plan = buildPlan(withGuitarChain(ampChain()), only);
    const types = plan.tracks[0].racks.map((r) => r.type);
    expect(types.filter((t) => t === AMP_TYPE)).toHaveLength(1);
    expect(types.indexOf(CABINET_TYPE)).toBe(types.indexOf(AMP_TYPE) + 1);

    const heard = renderPlan(x, RATE, sources, plan);
    const again = renderPlan(x, RATE, sources, plan);
    const off = renderPlan(
      x,
      RATE,
      sources,
      buildPlan(
        withGuitarChain(ampChain().map((e) => ({ ...e, on: e.fx !== 'amp' && e.on }))),
        only
      )
    );
    expect(heard.l.every(Number.isFinite)).toBe(true);
    expect(rms(heard.l)).toBeGreaterThan(1e-3);
    expect(heard.l.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThan(4);
    expect(heard.l).toEqual(again.l);
    const differs = rms(heard.l.map((v, i) => v - off.l[i])) / rms(heard.l);
    expect(differs).toBeGreaterThan(0.1);
    // An effect this version does not know is left out, not a crash.
    const odd = [...ampChain(), { id: 'new', fx: 'fromLater', on: true, values: {} }];
    expect(buildPlan(withGuitarChain(odd), only).tracks[0].racks).toHaveLength(types.length);
  });

  it('exports: the song and the guitar stem are written with the amp in them', async () => {
    const sources = demoSources(2);
    const session = withGuitarChain(ampChain());
    const song = await exportSong(x, RATE, sources, session, { what: 'song' });
    expect(song.name).toBe('Night Ferry.wav');
    const file = readWav(song.bytes);
    expect(file.l.length).toBeGreaterThan(RATE);
    expect(file.l.every(Number.isFinite)).toBe(true);
    expect(rms(file.l)).toBeGreaterThan(1e-3);

    const stems = await exportSong(x, RATE, sources, session, { what: 'stems' });
    const dry = await exportSong(x, RATE, sources, session, { what: 'stems', withEffects: false });
    const wet = readWav(stems.files['Other.wav']);
    const plain = readWav(dry.files['Other.wav']);
    expect(rms(wet.l)).toBeGreaterThan(1e-4);
    expect(rms(wet.l.map((v, i) => v - plain.l[i]))).toBeGreaterThan(1e-4);
  });
});
