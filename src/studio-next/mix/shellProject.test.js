// @vitest-environment node
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { describe, expect, it, vi } from 'vitest';
import { instantiate } from '../instruments/instrumentRuntime.js';
import { instantiateFx } from '../fx/fxModule.js';
import { fromMake, newDocument, readable, toMake } from '../shell/document.js';
import * as P from '../make/project.js';
import { addTake, newTrack } from '../record/takes.js';
import { exportSong } from '../export/exportSong.js';
import { readWav } from '../export/wav.js';
import { BLOCK, MixCore } from './mixCore.js';
import { listen } from './help.js';
import { newEffect } from './effects.js';
import { buildPlan } from './plan.js';
import { renderPlan } from './render.js';
import { renderPlanEngine } from './engineRender.js';
import { renderSources } from './makeSources.js';
import { fromMix, toMix } from './shellProject.js';
import { resample, songSources } from './songSources.js';

vi.setConfig({ testTimeout: 180000 });

const RATE = 48000;
const inst = () =>
  instantiate(
    new WebAssembly.Module(readFileSync('src/studio-next/instruments/sattari-inst.wasm'))
  );
const fx = () =>
  instantiateFx(new WebAssembly.Module(readFileSync('src/studio-next/fx/sattari-fx.wasm')));
const change = (doc, how) => {
  const before = toMix(doc);
  const after = structuredClone(before);
  how(after);
  return fromMix(doc, before, after);
};
/** A project with all three of Make's tracks playing. */
function song() {
  const doc = newDocument({ id: 'a', name: 'One', beat: true });
  let made = toMake(doc);
  made = P.addNotes(made, 'bass', P.starterNotes(made, 'bass'));
  made = P.addNotes(made, 'keys', P.starterNotes(made, 'keys'));
  return fromMake(doc, made);
}

describe('the shell’s project in Mix', () => {
  it('a project Mix has not touched has flat strips for Make’s tracks', async () => {
    const mix = toMix(newDocument({ id: 'a', name: 'One', beat: true }));
    expect(mix.tracks.map((t) => [t.id, t.stem, t.level, t.chain.length])).toEqual([
      ['beat', 'drm', 0, 0],
      ['bass', 'bas', 0, 0],
      ['keys', 'key', 0, 0],
    ]);
    expect(mix).toMatchObject({ title: 'One', artist: '', tempo: 92, master: { level: 0 } });
  });

  it('a project made to sing over nothing has no strips until Make is used', async () => {
    const doc = newDocument({ id: 'a', name: 'One' });
    expect(doc.record.beat).toBe(false);
    expect(toMix(doc).tracks).toEqual([]);
  });

  it('a change is kept in the document, Make’s part is left as it is', async () => {
    const doc = song();
    expect(change(doc, () => {})).toBe(doc);
    const next = change(doc, (s) => {
      s.tracks[1].level = -4;
      s.tracks[0].chain.push(newEffect('reverb'));
      s.artist = 'Someone';
    });
    expect(next.make).toBe(doc.make);
    expect(next.name).toBe('One');
    expect(readable(next)).toBe('ok');
    const read = toMix(JSON.parse(JSON.stringify(next)));
    expect(read.tracks[1].level).toBe(-4);
    expect(read.tracks[0].chain).toHaveLength(1);
    expect(read.artist).toBe('Someone');
    // Make's own changes keep the mix.
    expect(fromMake(next, P.setKey(toMake(next), 0, 'major')).mix).toBe(next.mix);
  });

  const x = fx();
  const sources = renderSources(inst(), toMake(song()), RATE);

  it('the strips are Make’s patterns, one each', async () => {
    const loop = Math.round((toMakeBeats() * 60 * RATE) / 92);
    for (const id of ['beat', 'bass', 'keys']) {
      expect(sources[id].loop).toBe(loop);
      expect(
        sources[id].l.subarray(0, loop).reduce((a, v) => Math.max(a, Math.abs(v)), 0)
      ).toBeGreaterThan(0.01);
    }
  });
  const toMakeBeats = () => P.loopBeats(toMake(song()));

  it('looping plays the next first bar with what rang out past the last', async () => {
    const core = new MixCore(x, RATE);
    core.setSources(sources);
    core.setPlan(buildPlan(toMix(song())));
    core.seek(0);
    core.looping = true;
    const loop = core.loopFrames;
    const out = new Float32Array(loop * 2);
    for (let at = 0; at < out.length; at += BLOCK) {
      core.process(BLOCK);
      out.set(core.outL.subarray(0, Math.min(BLOCK, out.length - at)), at);
    }
    const plan = renderPlan(x, RATE, sources, buildPlan(toMix(song())));
    const tail = plan.l.length - loop;
    let worst = 0;
    for (let i = 0; i < loop; i += 1) {
      const over = i < tail ? plan.l[loop + i] : 0;
      worst = Math.max(worst, Math.abs(out[loop + i] - (plan.l[i] + over)));
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('exports the project’s loop at -14, and Mix help listens to it', async () => {
    const mix = toMix(song());
    const out = await exportSong(x, RATE, sources, mix, { target: -14 });
    expect(Math.abs(out.report.lufs + 14)).toBeLessThan(0.1);
    expect(out.report.truePeakDb).toBeLessThanOrEqual(-1);
    expect(readWav(out.bytes).l.length).toBe(sources.beat.l.length);
    const found = listen(x, RATE, sources, mix);
    expect(found.heard.map((h) => h.kind)).toEqual(['drums', 'bass', 'other']);
  });
});

const engineBytes = readFileSync('src/studio-next/engine/sattari-engine.wasm');

/** A song with a voice: one take of a 440 Hz tone over bars 3 to 8, recorded at 44.1 kHz. */
function sung() {
  const data = Float32Array.from(
    { length: Math.round(16 * 44100 * (60 / 92) * 2) },
    (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 44100)
  );
  const take = { audio: 'a1', from: 3, to: 9, skip: 0, shift: 0.01, peaks: [] };
  const doc = song();
  const track = addTake(newTrack('voice-1', 'voice', 'Voice'), take);
  return {
    doc: { ...doc, record: { ...doc.record, tracks: [track] } },
    buffers: new Map([['a1', resample(data, 44100, RATE)]]),
  };
}
const soundOf = ({ doc, buffers }) =>
  songSources(renderSources(inst(), toMake(doc), RATE), doc.record, buffers, {
    bpm: 92,
    rate: RATE,
  });
const peak = (data, from, to) =>
  data.subarray(from, to).reduce((a, v) => Math.max(a, Math.abs(v)), 0);

describe('recorded takes in Mix', () => {
  const fxx = fx();
  const made = sung();
  const sources = soundOf(made);
  const barFrames = (4 * 60 * RATE) / 92;

  it('a recorded track is a strip, with Record’s mute and solo', () => {
    const mix = toMix(made.doc);
    expect(mix.tracks.map((t) => [t.id, t.stem])).toEqual([
      ['voice-1', 'vox'],
      ['beat', 'drm'],
      ['bass', 'bas'],
      ['keys', 'key'],
    ]);
    const muted = change(made.doc, (s) => {
      s.tracks[0].mute = true;
      s.tracks[0].level = -3;
    });
    expect(muted.record.tracks[0].mute).toBe(true);
    expect(muted.record.tracks[0].takes).toBe(made.doc.record.tracks[0].takes);
    expect(toMix(muted).tracks[0]).toMatchObject({ mute: true, level: -3 });
    expect(change(made.doc, (s) => (s.tracks[0].pan = 5)).record).toBe(made.doc.record);
  });

  it('the take sits on its bars, and Make’s loop repeats under all of it', () => {
    const voice = sources['voice-1'];
    expect(voice.loop).toBeGreaterThanOrEqual(Math.round(8 * barFrames) - 4);
    expect(peak(voice.l, 0, Math.round(2 * barFrames) - 4)).toBe(0);
    expect(peak(voice.l, Math.round(2.1 * barFrames), Math.round(7.9 * barFrames))).toBeCloseTo(
      0.3,
      2
    );
    expect(peak(voice.l, Math.round(8 * barFrames) + 4, voice.l.length)).toBe(0);
    expect(sources.beat.loop).toBe(voice.loop);
    expect(peak(sources.beat.l, voice.loop - Math.round(barFrames), voice.loop)).toBeGreaterThan(
      0.01
    );
  });

  it('exports with the voice, and through the engine as through the mix core', async () => {
    const mix = change(made.doc, (s) => {
      s.tracks[0].level = -4;
      s.tracks[0].pan = 20;
      s.tracks[0].chain.push(newEffect('echo'), newEffect('squash'));
      s.tracks[1].level = -6;
      s.master.level = -2;
    });
    const session = toMix(mix);
    const engine = (plan, size) => renderPlanEngine(engineBytes, RATE, sources, plan, size);
    const without = toMix(change(mix, (s) => (s.tracks[0].mute = true)));
    for (const target of [null, -14]) {
      const core = await exportSong(fxx, RATE, sources, session, { target, bits: 32 });
      const out = await exportSong(fxx, RATE, sources, session, {
        target,
        bits: 32,
        render: engine,
      });
      const a = readWav(core.bytes);
      const b = readWav(out.bytes);
      expect(b.l.length).toBe(a.l.length);
      let diff = 0;
      let level = 0;
      for (let i = 0; i < a.l.length; i += 1) {
        diff += (a.l[i] - b.l[i]) ** 2 + (a.r[i] - b.r[i]) ** 2;
        level += a.l[i] ** 2 + a.r[i] ** 2;
      }
      const db = 10 * Math.log10(diff / level);
      process.stdout.write(`engine against core, target ${target}: ${db.toFixed(1)} dB\n`);
      expect(db).toBeLessThan(-60);
      if (target) {
        expect(Math.abs(out.report.lufs - target)).toBeLessThan(0.1);
        expect(out.report.truePeakDb).toBeLessThanOrEqual(-1);
      }
    }
    const silent = await exportSong(fxx, RATE, sources, without, { target: null, render: engine });
    const full = await exportSong(fxx, RATE, sources, session, { target: null, render: engine });
    expect(Buffer.from(silent.bytes).equals(Buffer.from(full.bytes))).toBe(false);
  });
});
