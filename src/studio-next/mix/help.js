// Mix help: listens to each track once, names what it thinks it is, and proposes a few small
// changes. Measured rules only; no learned model. Every change can be turned off, and the
// whole set undone, because changes are applied to a copy of the person's own mix.
//
// Measured per track, after its fader: loudness (BS.1770, gated), how its energy is spread
// over frequency, peaks over average (crest), and how much its level moves in 0.4 s steps.
//
// The rules (R1..R6 below) are RULES. Each is small on purpose.
import { W, fill } from '../mock/words.js';
import { newEffect } from './effects.js';
import { buildPlan } from './plan.js';
import { measure, renderPlan, toDb } from './render.js';

export const RULES = [
  'R1 balance. The voice (else the drums, else the loudest track) is the reference. A track has a place under it: drums 2, bass 4, guitar 6, anything else 8 loudness units. If something is louder than the voice, the voice goes up by at most 2 dB; a track more than 2 units above its place comes down by half the excess, at most 3 dB. Nothing else is ever turned up.',
  'R2 de-essing. A voice whose 5 to 9 kHz part is within 23 dB of its 300 Hz to 3 kHz part in its brightest moments gets Soften S at 35 %.',
  'R3 compression. A voice or bass whose loud and quiet moments are more than 9 dB apart gets Squash, ratio 2, starting just under its loud moments.',
  'R4 room for the bass. A guitar or other track with low end (under 150 Hz) within 12 dB of the bass gets Low -3 dB.',
  'R5 rumble. A voice with much energy under 80 Hz (within 20 dB of the whole) gets the low cut of Clean up, without its gate.',
  'R6 headroom. If the new sum peaks above -6 dBFS, the master comes down to it, at most 6 dB.',
];

export const KINDS = ['voice', 'drums', 'bass', 'guitar', 'other'];
export const KIND_WORD = {
  voice: W.heardVoice,
  drums: W.heardDrums,
  bass: W.heardBass,
  guitar: W.heardGuitar,
  other: W.heardOther,
};
const FROM_TRACK = {
  [W.voice]: 'voice',
  [W.beat]: 'drums',
  [W.bassTrack]: 'bass',
  [W.guitar]: 'guitar',
  [W.keys]: 'other',
};

/** A second order Butterworth filter run over a copy. */
function filtered(x, rate, type, hz) {
  const k = Math.tan((Math.PI * hz) / rate);
  const norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const low = type === 'low';
  const b0 = (low ? k * k : 1) * norm;
  const b1 = (low ? 2 : -2) * b0;
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i += 1) {
    const v = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = v;
    y[i] = v;
  }
  return y;
}

/** Energy in each 0.4 s step. */
function steps(x, rate) {
  const size = Math.round(0.4 * rate);
  const out = [];
  for (let at = 0; at + size <= x.length; at += size) {
    let sum = 0;
    for (let i = at; i < at + size; i += 1) sum += x[i] * x[i];
    out.push(sum / size);
  }
  return out;
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
};
const db10 = (power) => 10 * Math.log10(power + 1e-20);

export function features(mono, rate) {
  const all = steps(mono, rate);
  const loudest = Math.max(...all, 0);
  // Steps within 40 dB of the loudest count as sound.
  const on = all.map((p, i) => (p > loudest * 1e-4 && p > 1e-9 ? i : -1)).filter((i) => i >= 0);
  const total = on.reduce((sum, i) => sum + all[i], 0) || 1e-20;
  const band = (type, hz, type2, hz2) => {
    let y = filtered(filtered(mono, rate, type, hz), rate, type, hz);
    if (type2) y = filtered(filtered(y, rate, type2, hz2), rate, type2, hz2);
    return steps(y, rate);
  };
  const share = (s) => db10(on.reduce((sum, i) => sum + s[i], 0) / total);
  const mid = band('high', 300, 'low', 3000);
  const sib = band('high', 5000, 'low', 9000);
  let peak = 0;
  for (const v of mono) peak = Math.max(peak, Math.abs(v));
  return {
    sub: share(band('low', 80)),
    low150: share(band('low', 150)),
    low250: share(band('low', 250)),
    mid: share(mid),
    sib: share(sib),
    // The brightest tenth of the moments, against the middle of the sound.
    brightest:
      db10(
        percentile(
          on.map((i) => sib[i]),
          0.9
        )
      ) -
      db10(
        percentile(
          on.map((i) => mid[i]),
          0.5
        )
      ),
    spread:
      db10(
        percentile(
          on.map((i) => all[i]),
          0.95
        )
      ) -
      db10(
        percentile(
          on.map((i) => all[i]),
          0.2
        )
      ),
    crest: toDb(peak) - db10(total / Math.max(1, on.length)),
    loudDb: db10(
      percentile(
        on.map((i) => all[i]),
        0.75
      )
    ),
    active: all.length ? on.length / all.length : 0,
  };
}

/** What a track sounds like, from measures alone. A guess, shown and correctable. */
export function guessKind(f) {
  // Drums first: a kick can hold most of a kit's energy, as a bass does, but it hits and stops.
  if (f.crest > 14 && f.low150 > -6 && f.sib > -30) return 'drums';
  if (f.low250 > -1.5) return 'bass';
  if (f.mid > -2.5 && f.brightest > -30) return 'voice';
  if (f.crest > 11 && f.sib > -30) return 'guitar'; // plucks and picks have some top
  return 'other';
}

const half = (v) => Math.round(v * 2) / 2;
const signed = (v) => `${v}`.replace('-', '−');
const PLACE = { voice: 0, drums: -2, bass: -4, guitar: -6, other: -8 };

/**
 * Listens and proposes. `corrections`: { trackId: kind } set by the person.
 * Returns { heard, changes, left }.
 */
export function listen(x, rate, sources, session, corrections = {}) {
  const tracks = session.tracks.filter((t) => sources[t.id]);
  const heard = tracks.map((t) => {
    const mix = renderPlan(x, rate, sources, buildPlan(session, { only: [t.id], masterDb: 0 }));
    const mono = Float32Array.from(mix.l, (v, i) => 0.5 * (v + mix.r[i]));
    const f = features(mono, rate);
    const measured = guessKind(f);
    // What the person said wins: a correction, then the kind they gave the track.
    const kind = corrections[t.id] ?? FROM_TRACK[t.kind] ?? measured;
    return {
      id: t.id,
      name: t.name,
      kind,
      measured,
      lufs: measure(x, rate, mix).lufs,
      features: f,
    };
  });

  const audible = heard.filter((h) => h.lufs > -60);
  const changes = [];
  const add = (change) => changes.push({ on: true, ...change });
  const left = session.tracks.filter((t) => t.leaveAlone);
  const free = audible.filter((h) => !left.some((t) => t.id === h.id));
  const trackOf = (id) => session.tracks.find((t) => t.id === id);
  const has = (id, fx) => trackOf(id).chain.some((e) => e.fx === fx && e.on);

  const byKind = (kind) =>
    audible.filter((h) => h.kind === kind).sort((a, b) => b.lufs - a.lufs)[0];
  const anchor =
    byKind('voice') ?? byKind('drums') ?? [...audible].sort((a, b) => b.lufs - a.lufs)[0];

  if (anchor) {
    // R1
    let reference = anchor.lufs;
    const over = Math.max(
      0,
      ...audible.filter((h) => h !== anchor).map((h) => h.lufs - anchor.lufs)
    );
    if (anchor.kind === 'voice' && over > 0 && free.includes(anchor)) {
      const up = half(Math.min(2, over));
      if (up >= 0.5) {
        add({ type: 'level', trackId: anchor.id, db: up, why: 'R1' });
        reference += up;
      }
    }
    for (const h of free) {
      if (h === anchor) continue;
      const excess = h.lufs - reference - (PLACE[h.kind] - PLACE[anchor.kind]);
      if (excess <= 2) continue;
      const down = half(Math.min(3, excess / 2));
      add({ type: 'level', trackId: h.id, db: -down, why: 'R1' });
    }
  }
  const bassTrack = byKind('bass');
  for (const h of free) {
    const f = h.features;
    // R2
    if (h.kind === 'voice' && f.brightest > -23 && !has(h.id, 'softenS')) {
      add({
        type: 'effect',
        trackId: h.id,
        fx: 'softenS',
        values: { amount: 35 },
        why: 'R2',
      });
    }
    // R3
    if ((h.kind === 'voice' || h.kind === 'bass') && f.spread > 9 && !has(h.id, 'squash')) {
      const startsAt = Math.max(-40, Math.min(-6, Math.round(f.loudDb - 2 - trackOf(h.id).level)));
      add({
        type: 'effect',
        trackId: h.id,
        fx: 'squash',
        values: { startsAt, ratio: 2 },
        why: 'R3',
      });
    }
    // R4
    if (bassTrack && (h.kind === 'guitar' || h.kind === 'other')) {
      const low = h.lufs + f.low150;
      const theirs = bassTrack.lufs + bassTrack.features.low150;
      const tone = trackOf(h.id).chain.find((e) => e.fx === 'tone' && e.on);
      if (low > theirs - 12 && (tone?.values.low ?? 0) > -3) {
        add({ type: 'low', trackId: h.id, db: -3, why: 'R4' });
      }
    }
    // R5
    const cleaned = trackOf(h.id).chain.some(
      (e) => e.fx === 'cleanUp' && e.on && e.values.cutRumble
    );
    if (h.kind === 'voice' && f.sub > -20 && !cleaned) {
      add({
        type: 'effect',
        trackId: h.id,
        fx: 'cleanUp',
        values: { cutRumble: 1, gate: 0 },
        why: 'R5',
      });
    }
  }
  // R6, on the sum as it would be.
  const next = applyHelp(session, changes, 100);
  const sum = renderPlan(x, rate, sources, buildPlan(next));
  let peak = 0;
  for (let i = 0; i < sum.l.length; i += 1)
    peak = Math.max(peak, Math.abs(sum.l[i]), Math.abs(sum.r[i]));
  const above = toDb(peak) - -6;
  if (above > 0.25) add({ type: 'master', db: -Math.min(6, half(above + 0.24)), why: 'R6' });

  return {
    heard,
    changes: changes.map((c, i) => ({ id: `change-${i}`, ...c })),
    left: left.map((t) => t.name),
  };
}

/** The person's mix with the changes that are on, at `amount` percent. Never edits in place. */
export function applyHelp(session, changes, amount = 100) {
  const next = structuredClone(session);
  const part = amount / 100;
  if (part <= 0) return next;
  for (const change of changes) {
    if (!change.on) continue;
    if (change.type === 'master') {
      next.master.level += change.db * part;
      continue;
    }
    const track = next.tracks.find((t) => t.id === change.trackId);
    if (!track || track.leaveAlone) continue;
    if (change.type === 'level') track.level += change.db * part;
    else if (change.type === 'low') {
      let tone = track.chain.find((e) => e.fx === 'tone' && e.on);
      if (!tone) {
        tone = track.chain.find((e) => e.fx === 'tone');
        if (tone) tone.on = true;
        else track.chain.push((tone = newEffect('tone')));
      }
      tone.values.low = Math.min(tone.values.low, change.db * part);
    } else {
      const values = { ...change.values };
      if (change.fx === 'softenS') values.amount *= part;
      // Less of a squash: a lighter ratio.
      if (change.fx === 'squash') values.ratio = 1 + (values.ratio - 1) * part;
      const existing = track.chain.find((e) => e.fx === change.fx);
      if (existing) {
        existing.on = true;
        Object.assign(existing.values, values);
      } else {
        const effect = newEffect(change.fx, values);
        effect.id = `help-${change.id}`;
        // De-essing and the low cut come before the effects that add to the sound.
        const at = track.chain.findIndex((e) => e.fx === 'echo' || e.fx === 'reverb');
        if (change.fx === 'cleanUp') track.chain.unshift(effect);
        else track.chain.splice(at < 0 ? track.chain.length : at, 0, effect);
      }
    }
  }
  return next;
}

/** A change in the words of the picture, with its reason when the words file has one. */
export function changeText(change, session) {
  const name = session.tracks.find((t) => t.id === change.trackId)?.name;
  const size = Math.abs(change.db ?? 0);
  if (change.type === 'master') return fill(W.helpRoom, size);
  if (change.type === 'low') return fill(W.helpLow, name, signed(change.db));
  if (change.type === 'effect') {
    const effect = { softenS: W.softenS, squash: W.squash, cleanUp: W.cleanUp }[change.fx];
    return fill(W.helpAdded, name, effect);
  }
  return fill(change.db > 0 ? W.helpUp : W.helpDown, name, size);
}
