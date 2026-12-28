// A project in beats, turned into what the engine holds: tracks with their inserts and
// curves, clips with exact sample places and envelopes, and the list of what the engine
// cannot do yet. Pure: no audio, no engine. The live adapter and the export use the same one,
// which is what makes them sound the same.
import { linearGain } from '../../utils/arrangementModel.js';
import { EFFECTS } from '../../utils/arrangementEffects.js';
import { masterStemGain } from '../../utils/masterOutput.js';
import {
  normalizeReturns,
  percentGain,
  returnDelaySeconds,
  returnTail,
  sendGain,
  RETURN_BUSES,
} from '../../utils/mixerReturns.js';
import { beatToSeconds, normalizeTempoMap, secondsToBeat } from '../project/tempoMap.js';
import { EQ, FX, LIMITS, RACK } from './engineProtocol.js';

// The old engine's three-band EQ, as three engine bands (same cook-book filters).
const EQ_BANDS = [
  { key: 'low', kind: EQ.lowShelf, frequency: 200, q: Math.SQRT1_2 },
  { key: 'mid', kind: EQ.bell, frequency: 1000, q: 0.7 },
  { key: 'high', kind: EQ.highShelf, frequency: 5000, q: Math.SQRT1_2 },
];

// Whole samples at or after a time, forgiving the last bit of floating point.
const ceilSample = (x) => Math.ceil(x - 1e-6);

const points = (list, x, y) => {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a.time - b.time || a.beat - b.beat);
  const out = new Float64Array(sorted.length * 2);
  sorted.forEach((point, i) => {
    out[2 * i] = x(point);
    out[2 * i + 1] = y(point.value);
  });
  return out;
};

const values = (effect) =>
  Object.fromEntries(
    Object.entries(EFFECTS[effect.type].params).map(([key, spec]) => [
      key,
      effect.params[key] ?? spec.value,
    ])
  );

// Web Audio's compressor adds make-up gain of its own: 0.6 of what it takes off a full-scale
// signal. The rack's does not, so it is set as a number.
const webAudioMakeup = (threshold, ratio) => 0.6 * -threshold * (1 - 1 / ratio);

/** An old effect as a rack unit: { rack, params: [[id, value]], curves: [[key, id, map]] }. */
function asRack(type, v) {
  const same = (value) => value;
  const ms = (value) => value * 1000;
  if (type === 'comp')
    return {
      rack: RACK.compressor,
      params: [
        [0, v.threshold],
        [1, v.ratio],
        [2, 12], // the old studio's knee
        [3, ms(v.attack)],
        [4, ms(v.release)],
        [6, Math.min(24, webAudioMakeup(v.threshold, v.ratio))],
      ],
      curves: [
        ['threshold', 0, same],
        ['ratio', 1, same],
        ['attack', 3, ms],
        ['release', 4, ms],
      ],
    };
  if (type === 'space')
    return {
      rack: RACK.reverb,
      // The old impulse: noise falling by e^8 over 1.8 s, which is 60 dB in 1.55 s.
      params: [
        [0, 1.55],
        [2, 0],
        [3, 18000],
        [4, 20],
        [8, v.mix],
      ],
      curves: [['mix', 8, same]],
    };
  return { rack: RACK.width, params: [[0, v.width]], curves: [['width', 0, same]] };
}

// The rack's reverb is louder or quieter with its decay; the old return was the same energy
// at every setting. dB to bring the one to the other, measured at size 45, tone 50.
const REVERB_TRIM = [
  [0.3, -4.3],
  [1, -4.1],
  [2.4, -3.5],
  [5, -2.7],
  [10, -1.7],
];
const reverbTrim = (decay) => {
  const above = REVERB_TRIM.findIndex(([at]) => at >= decay);
  if (above <= 0) return REVERB_TRIM[above === 0 ? 0 : REVERB_TRIM.length - 1][1];
  const [a, x] = REVERB_TRIM[above - 1];
  const [b, y] = REVERB_TRIM[above];
  return x + ((y - x) * (decay - a)) / (b - a);
};

/** A return bus as a chain of the engine: the rack's reverb (A) or echo (B), all wet. */
function returnChain(bus, p, bpm, unsupported) {
  let rack;
  let params;
  if (bus === 'a') {
    rack = RACK.reverb;
    params = [
      [0, p.decay],
      [1, p.size / 100],
      [2, p.preDelay],
      // The old tone control: below the middle it darkens, above it thins.
      [3, p.tone < 50 ? Math.min(18000, 1200 * (20000 / 1200) ** (p.tone / 50)) : 18000],
      [4, p.tone > 50 ? 20 * 40 ** ((p.tone - 50) / 50) : 20],
      [6, 0],
      [8, 1],
      [9, reverbTrim(p.decay)],
    ];
  } else {
    const ms = returnDelaySeconds(p.division, bpm) * 1000;
    if (ms > 2000) unsupported.add('a return echo longer than 2 seconds');
    rack = RACK.echo;
    params = [
      [0, 0],
      [2, Math.min(2000, ms)],
      [3, p.feedback / 100],
      [4, p.pingPong ? 1 : 0],
      [5, 1],
      [6, (p.tone - 50) / 50],
      [7, 0],
      [8, 0],
      [9, 1],
    ];
  }
  return {
    bus: RETURN_BUSES.indexOf(bus),
    gain: p.muted ? 0 : percentGain(p.level),
    inserts: [{ fx: FX.rack, rack, key: `return-${bus}`, params, bypass: false }],
  };
}

const sendsOf = (track) => RETURN_BUSES.map((bus) => sendGain(track.sends?.[bus] ?? 0));

/** Seconds a project's returns go on sounding after its last clip. */
export function returnsTailOf(project, returns, bpm) {
  const params = normalizeReturns(returns);
  return Math.max(
    0,
    ...RETURN_BUSES.filter((bus, i) =>
      project.tracks.some((track) => !track.offline && sendsOf(track)[i] > 0)
    ).map((bus) => returnTail(bus, params[bus], bpm))
  );
}

/** The inserts of one track: [{ fx, rack?, key?, params: [[id, value]], bypass? }] and curves. */
function inserts(track, sampleRate, sampleOfBeat, unsupported) {
  const slots = [];
  const curves = [];
  const curve = (effect, key, slot, param, map) => {
    const found = track.automation?.[`fx:${effect.id}:${key}`];
    if (found?.length && !effect.bypass)
      curves.push({
        slot,
        param,
        points: points(found, (point) => sampleOfBeat(point.beat), map),
      });
  };
  for (const effect of track.effects || []) {
    const v = values(effect);
    if (effect.type === 'eq') {
      for (const band of EQ_BANDS) {
        const slot = slots.length;
        slots.push({
          fx: FX.eq,
          params: [
            [0, band.kind],
            [1, band.frequency],
            [3, band.q],
            [2, effect.bypass ? 0 : v[band.key]],
          ],
        });
        curve(effect, band.key, slot, 2, (value) => value);
      }
    } else if (effect.type === 'echo') {
      const slot = slots.length;
      const mix = effect.bypass ? 0 : v.mix;
      const time = v.time * sampleRate;
      if (time >= LIMITS.echoFrames) unsupported.add('an echo this long at this sample rate');
      slots.push({
        fx: FX.echo,
        params: [
          [0, time],
          [1, v.feedback],
          [2, mix],
          [3, 1 - mix],
          // A delay in a feedback loop costs the browser one render block on every repeat;
          // old projects were heard that way.
          [4, 128],
        ],
      });
      curve(effect, 'time', slot, 0, (value) => value * sampleRate);
      curve(effect, 'feedback', slot, 1, (value) => value);
      curve(effect, 'mix', slot, 2, (value) => value);
      curve(effect, 'mix', slot, 3, (value) => 1 - value);
    } else if (effect.type === 'heat') {
      const slot = slots.length;
      slots.push({
        fx: FX.shape,
        key: effect.id,
        params: [
          [0, v.drive],
          [1, 10 ** (v.output / 20)],
          [2, effect.bypass ? 0 : 1],
        ],
      });
      curve(effect, 'drive', slot, 0, (value) => value);
      curve(effect, 'output', slot, 1, (value) => 10 ** (value / 20));
    } else {
      // Comp, Space and Image are units of the rack.
      const slot = slots.length;
      const { rack, params, curves: bound } = asRack(effect.type, v);
      slots.push({ fx: FX.rack, rack, key: effect.id, params, bypass: effect.bypass });
      for (const [key, param, map] of bound) curve(effect, key, slot, param, map);
    }
  }
  if (slots.length > LIMITS.slots) unsupported.add('this many effects on one track');
  return { slots: slots.slice(0, LIMITS.slots), curves };
}

function clipSpec(track, clip, { tempoMap, sampleRate }) {
  const startSeconds = beatToSeconds(tempoMap, clip.startBeat);
  const exact = startSeconds * sampleRate;
  const startSample = ceilSample(exact);
  const endSample = ceilSample((startSeconds + clip.duration) * sampleRate);
  const late = Math.max(0, startSample - exact); // samples from the clip's true start
  const x = (point) => point.time * sampleRate - late;
  const line = (pairs) => Float64Array.from(pairs.flatMap(([time, y]) => [time, y]));
  const automation = clip.automation || {};
  const fadeIn = clip.fadeInCurve
    ? points(clip.fadeInCurve, x, (v) => v)
    : clip.fadeIn
      ? line([
          [-late, 0],
          [clip.fadeIn * sampleRate - late, 1],
        ])
      : null;
  const fadeOut = clip.fadeOutCurve
    ? points(clip.fadeOutCurve, x, (v) => v)
    : clip.fadeOut
      ? line([
          [(clip.duration - clip.fadeOut) * sampleRate - late, 1],
          [clip.duration * sampleRate - late, 0],
        ])
      : null;
  const midi = clip.kind === 'midi';
  // A playback rate is a 32-bit float in the browser; an instrument pattern is rendered at 1.
  const rate = midi ? 1 : Math.fround(clip.rate || 1);
  return {
    id: clip.id,
    trackId: track.id,
    source: clip,
    startBeat: secondsToBeat(tempoMap, startSample / sampleRate),
    startSample,
    length: Math.max(1, endSample - startSample),
    offsetSeconds: midi ? 0 : clip.offset || 0,
    // Seconds of source between the clip's true start and its first sample.
    lateSeconds: (late / sampleRate) * rate,
    rate,
    gain: linearGain(clip.gain) * (clip.mixGain ?? 1),
    pan: automation.pan?.length ? 0 : track.automation?.pan?.length ? 0 : track.pan,
    env: {
      fadeIn,
      fadeOut,
      volume: points(automation.volume, x, linearGain),
      pan: points(automation.pan, x, (v) => v),
      cutoff: points(automation.filter, x, (v) => v),
    },
  };
}

/**
 * `project` is version 2 (beats). Returns { tempoMap, signature, tracks, clips, unsupported }.
 * `stems`: the master's stem levels (settings.processing.stems), as the old engine takes them.
 * `returns`: the two return buses' settings (settings.returns).
 */
export function compileSong(project, { sampleRate, stems, returns } = {}) {
  const tempoMap = normalizeTempoMap(project.tempoMap);
  const unsupported = new Set();
  const sampleOfBeat = (beat) => beatToSeconds(tempoMap, beat) * sampleRate;
  const solo = project.tracks.some((track) => track.solo);
  const tracks = [];
  const clips = [];
  for (const track of project.tracks) {
    if (track.offline) continue;
    const live = track.clips.filter((clip) => !clip.disabled);
    if (!live.length) continue;
    if (track.role === 'reference') unsupported.add('a printed reference track');
    const audible = !track.muted && (!solo || track.solo);
    const level = (audible ? 1 : 0) * masterStemGain(stems, track.stemRole);
    const volume = track.automation?.volume;
    const chain = inserts(track, sampleRate, sampleOfBeat, unsupported);
    tracks.push({
      id: track.id,
      sends: sendsOf(track),
      gain: volume?.length ? level : level * linearGain(track.gain),
      inserts: chain.slots,
      insertCurves: chain.curves,
      env: {
        gain: points(volume, (point) => sampleOfBeat(point.beat), linearGain),
        pan: points(
          track.automation?.pan,
          (point) => sampleOfBeat(point.beat),
          (v) => v
        ),
      },
    });
    for (const clip of live) clips.push(clipSpec(track, clip, { tempoMap, sampleRate }));
  }
  if (tracks.length > LIMITS.tracks) unsupported.add(`more than ${LIMITS.tracks} tracks`);
  if (clips.length > LIMITS.clips) unsupported.add(`more than ${LIMITS.clips} clips`);
  const settings = normalizeReturns(returns);
  const used = RETURN_BUSES.filter((bus, i) => tracks.some((track) => track.sends[i] > 0));
  return {
    tempoMap,
    signature: project.signature || { numerator: 4, denominator: 4 },
    signatureMap: project.signatureMap,
    returns: used.map((bus) => returnChain(bus, settings[bus], tempoMap[0].bpm, unsupported)),
    tracks,
    clips,
    unsupported: [...unsupported],
  };
}
