// The song the Mix page opens with until real projects arrive: five tracks made by code, the
// ones of the reference pictures. None of it is a recording.
import { W } from '../mock/words.js';
import { newEffect } from './effects.js';
import { RATE } from './format.js';

export { RATE };

export function seeded(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** A voice-like line: harmonics with two formants, pauses between phrases, "s" noises. */
export function voice(frames, tempo, { seed = 1, level = 0.22, hiss = 0.05 } = {}) {
  const out = new Float32Array(frames);
  const beat = (60 / tempo) * RATE;
  const notes = [69, 72, 71, 69, 67, 69, 64, 0];
  const noise = seeded(seed);
  let phase = 0;
  let last = 0;
  for (let i = 0; i < frames; i += 1) {
    const step = Math.floor(i / beat);
    const note = notes[step % notes.length];
    const t = (i % beat) / beat;
    // "s": a burst of bright noise at the start of every third note.
    const white = noise();
    const bright = white - last;
    last = white;
    if (step % 3 === 0 && t < 0.12) out[i] += hiss * bright * Math.sin((t / 0.12) * Math.PI);
    if (!note) continue;
    const f = hz(note) * (1 + 0.004 * Math.sin((2 * Math.PI * 5.5 * i) / RATE));
    phase += (2 * Math.PI * f) / RATE;
    const envelope = Math.min(1, t * 12, (1 - t) * 6) * (step % 8 < 4 ? 1 : 0.55);
    let v = 0;
    for (let h = 1; h <= 12; h += 1) {
      const at = f * h;
      const formants =
        Math.exp(-(((at - 700) / 400) ** 2)) + 0.5 * Math.exp(-(((at - 2400) / 600) ** 2));
      v += (Math.sin(phase * h) / h) * (0.35 + formants);
    }
    out[i] += level * envelope * v;
  }
  return out;
}

/** Plucked strings (Karplus and Strong), an arpeggio in eighths. */
export function guitar(frames, tempo, { seed = 2, level = 0.3 } = {}) {
  const out = new Float32Array(frames);
  const eighth = Math.round((30 / tempo) * RATE);
  const chords = [
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [48, 52, 55, 60],
    [43, 50, 55, 59],
  ];
  const noise = seeded(seed);
  for (let n = 0; n * eighth < frames; n += 1) {
    const chord = chords[Math.floor(n / 8) % chords.length];
    const length = Math.max(2, Math.round(RATE / hz(chord[n % chord.length])));
    const line = Float32Array.from({ length }, () => noise());
    const start = n * eighth;
    let at = 0;
    for (let i = start; i < Math.min(frames, start + eighth * 3); i += 1) {
      const next = (at + 1) % length;
      const y = line[at];
      line[at] = 0.497 * (line[at] + line[next]);
      at = next;
      out[i] += level * y * Math.min(1, (start + eighth * 3 - i) / 400);
    }
  }
  return out;
}

export function beat(frames, tempo, { seed = 3, level = 0.7 } = {}) {
  const out = new Float32Array(frames);
  const sixteenth = (15 / tempo) * RATE;
  const noise = seeded(seed);
  let last = 0;
  for (let i = 0; i < frames; i += 1) {
    const step = Math.floor(i / sixteenth) % 16;
    const t = (i % sixteenth) / RATE + (step % 16 === 1 || step === 9 ? sixteenth / RATE : 0);
    const since = (i % sixteenth) / RATE;
    const white = noise();
    const bright = white - last;
    last = white;
    if (step === 0 || step === 1 || step === 8 || step === 9)
      out[i] +=
        level * Math.exp(-t * 14) * Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-t * 40)) * t);
    if (step === 4 || step === 12) out[i] += level * 0.55 * Math.exp(-since * 22) * white;
    if (step % 2 === 0) out[i] += level * 0.16 * Math.exp(-since * 90) * bright;
  }
  return out;
}

export function bass(frames, tempo, { level = 0.32 } = {}) {
  const out = new Float32Array(frames);
  const beatFrames = (60 / tempo) * RATE;
  const roots = [33, 29, 36, 31];
  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    const bar = Math.floor(i / (beatFrames * 4));
    const t = (i % beatFrames) / beatFrames;
    phase += (2 * Math.PI * hz(roots[bar % roots.length])) / RATE;
    const envelope = Math.min(1, t * 30) * Math.exp(-t * 1.4) * Math.min(1, (1 - t) * 20);
    out[i] =
      level *
      envelope *
      (Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.12 * Math.sin(3 * phase));
  }
  return out;
}

/** Soft chords, from the fifth bar. */
export function piano(frames, tempo, { level = 0.14, fromBar = 4 } = {}) {
  const out = new Float32Array(frames);
  const bar = (240 / tempo) * RATE;
  const chords = [
    [57, 60, 64],
    [53, 57, 60],
    [55, 60, 64],
    [55, 59, 62],
  ];
  for (let i = Math.floor(fromBar * bar); i < frames; i += 1) {
    const chord = chords[Math.floor(i / bar) % chords.length];
    const t = (i % bar) / RATE;
    let v = 0;
    for (const note of chord) {
      const w = 2 * Math.PI * hz(note) * t;
      v +=
        Math.sin(w) +
        0.3 * Math.sin(2 * w) * Math.exp(-t * 2) +
        0.1 * Math.sin(3 * w) * Math.exp(-t * 4);
    }
    out[i] = level * v * Math.min(1, t * 200) * Math.exp(-t * 1.1);
  }
  return out;
}

const track = (id, name, kind, stem, level, pan, sound, chain) => ({
  id,
  name,
  kind,
  stem,
  level,
  pan,
  mute: false,
  solo: false,
  leaveAlone: false,
  sound,
  chain,
});

export function demoSession() {
  return {
    title: 'Night Ferry',
    artist: '',
    tempo: 92,
    key: W.aMinor,
    master: { level: 0 },
    tracks: [
      track('vocal', 'Lead vocal', W.voice, 'vox', -6, 0, W.cleanVocal, [
        newEffect('cleanUp'),
        newEffect('tone', { low: -2, high: 1.5 }),
        newEffect('squash', { startsAt: -19.2 }),
        newEffect('echo', {}, false),
        newEffect('reverb'),
      ]),
      track('guitar', 'Nylon guitar', W.guitar, 'gtr', -9.5, -20, W.soundClean, [
        newEffect('echo', {}, false),
        newEffect('reverb', { amount: 18, length: 1.4 }),
      ]),
      track('beat', 'Main beat', W.beat, 'drm', -4, 0, W.roundKit, [
        newEffect('squash', { startsAt: -12 }),
        newEffect('tone', {}, false),
      ]),
      track('bass', 'Sub bass', W.bassTrack, 'bas', -7, 0, W.roundBass, [
        newEffect('tone', { low: 1 }),
      ]),
      track('keys', 'Felt piano', W.keys, 'key', -12, 25, W.softKeys, [
        newEffect('echo', { amount: 14 }),
        newEffect('reverb', { amount: 30, length: 2.4 }),
      ]),
    ],
  };
}

/** The demo's sound, `bars` long. */
export function demoSources(bars = 8, tempo = 92) {
  const frames = Math.round((bars * 240 * RATE) / tempo);
  const made = {
    vocal: voice(frames, tempo),
    guitar: guitar(frames, tempo),
    beat: beat(frames, tempo),
    bass: bass(frames, tempo),
    keys: piano(frames, tempo),
  };
  return Object.fromEntries(Object.entries(made).map(([id, l]) => [id, { l, r: l }]));
}
