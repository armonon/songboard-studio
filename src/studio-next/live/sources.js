import { analyzeSong } from '../analysis/analyzeSong.js';
import { songKey } from '../analysis/songKey.js';
import { loadInstrumentModule } from '../instruments/instrumentHost.js';
import { createInstrument, render } from '../instruments/instrumentRuntime.js';
import { command, CMD, P } from '../instruments/instrumentProtocol.js';
import { starterBass, starterChords } from '../instruments/starterNotes.js';

export const rate = 48000;
async function digest(data) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return 'sha256:' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export async function song(name, parts, known) {
  const n = Math.max(...parts.map((p) => p?.[0].length || 0));
  const mono = known ? null : new Float32Array(n),
    ids = [];
  for (const part of parts) {
    if (!part) {
      ids.push('');
      continue;
    }
    for (const channel of part) {
      ids.push(await digest(channel));
      if (!mono) continue;
      // Yield between chunks of long songs so input can reach the mixer
      // during import. Keep the exact original per-sample summation order.
      const chunk = 1 << 20;
      for (let from = 0; from < channel.length; from += chunk) {
        const end = Math.min(channel.length, from + chunk);
        for (let i = from; i < end; i++) mono[i] += channel[i] / part.length;
        if (end < channel.length && globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      }
    }
  }
  const inKey = mono && songKey(mono, rate);
  const a =
    known ||
    (await analyzeSong(
      { numberOfChannels: 1, sampleRate: rate, getChannelData: () => mono },
      { drums: parts[1], transferChannels: true }
    ));
  // The newest key detector decides. The older one speaks only when that finds nothing.
  const found = await inKey;
  const bpm = a?.bpm || 120,
    offset = a?.downbeat || 0;
  const hash = await digest(new TextEncoder().encode(JSON.stringify(ids)));
  const meta = {
    name,
    hash,
    seconds: n / rate,
    sourceRate: rate,
    bpm,
    key: found?.key || a?.key || '',
    ...(known?.keyOther || found?.other ? { keyOther: found?.other || known.keyOther } : {}),
    ...(known ? {} : { keySure: !!found?.sure }),
    ...(known?.keySure === undefined ? {} : { keySure: known.keySure }),
    steady: !!a?.bpm,
    beatsPerBar: a?.beatsPerBar || 4,
    map: [
      [0, offset],
      [1, offset + 60 / bpm],
    ],
    stems: { from: parts.length === 1 ? 'whole' : 'given' },
  };
  return { meta, parts };
}
export async function decode(entries, name) {
  const ctx = new OfflineAudioContext(2, 1, rate);
  const parts = [];
  for (const entry of entries) {
    if (!entry) {
      parts.push(null);
      continue;
    }
    const buf = await ctx.decodeAudioData(await entry.file.arrayBuffer());
    parts.push(
      Array.from({ length: Math.min(buf.numberOfChannels, 2) }, (_, c) => buf.getChannelData(c))
    );
  }
  return song(name, parts);
}
export async function demo() {
  const { x } = await loadInstrumentModule();
  const result = [];
  for (const side of [0, 1]) {
    const bpm = 120,
      frames = (rate * 60) / bpm,
      key = side ? 7 : 9;
    const parts = [];
    for (let s = 0; s < 4; s++) {
      const inst = createInstrument(x, s === 1 ? 0 : 1, rate);
      const events = [
        [0, ...command(CMD.PARAM, P.SEQUENCE, 0, 0)],
        [0, ...command(s === 1 ? CMD.KIT : CMD.PRESET, s === 2 ? 0 : side + 1)],
      ];
      const hit = (b, n, v, d) => {
        if (s === 1) n += 36; // Pad bank starts at MIDI note 36.
        events.push([Math.round(b * frames), ...command(CMD.NOTE_ON, n, 0, -1, 0, v)]);
        events.push([Math.round((b + d) * frames), ...command(CMD.NOTE_OFF, n, 0, -1)]);
      };
      for (let bar = 0; bar < 4; bar++) {
        const base = 4 * bar;
        if (s === 1) {
          for (const b of [0, side ? 1.5 : 2, 3.5]) hit(base + b, 0, 0.72, 0.2);
          for (const b of [1, 3]) hit(base + b, 1, 0.56, 0.2);
          for (let j = 0; j < 8; j++) hit(base + j / 2, 2, 0.28, 0.12);
        }
      }
      const notes = s === 2 ? starterBass(key, 1) : starterChords(key, 1);
      if (s !== 1)
        for (const e of notes)
          hit(
            e.beat + (s === 0 ? (side ? 1 : 2) : 0),
            e.note + (s === 0 ? 12 : 0),
            s === 2 ? 0.6 : 0.38,
            s === 0 ? 1 : e.length
          );
      const { left, right } = render(
        x,
        inst,
        events.sort((a, b) => a[0] - b[0]),
        16 * frames
      );
      x.sat_inst_destroy(inst);
      parts.push(
        [left, right].map((a) => {
          const v = new Float32Array(a.length * 4);
          for (let j = 0; j < 4; j++) v.set(a, j * a.length);
          return v;
        })
      );
    }
    result.push(
      await song(side ? 'Glass Harbour' : 'Paper Lanterns', parts, {
        bpm,
        key: side ? 'G minor' : 'A minor',
      })
    );
  }
  return result;
}
export function stretch(channels, bpm, target, pitch, treatment) {
  if (!channels || (!pitch && bpm === target && treatment?.grid == null))
    return Promise.resolve(channels);
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./stretch.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => {
      w.terminate();
      if (data.error) reject(Error(data.error));
      else resolve(data.out);
    };
    w.onerror = (e) => {
      w.terminate();
      reject(Error(e.message || 'Change failed'));
    };
    w.postMessage({ channels, bpm, target, pitch, rate, treatment });
  });
}
