// Stereo-linked detector. Combine the channels' energy, not their waveforms,
// so opposite-polarity hits are still visible. No work on the audio thread.
function attacks(channels, rate) {
  const hop = Math.round(rate * 0.002),
    size = Math.ceil(channels[0].length / hop);
  const rise = new Float32Array(size);
  let previous = 0,
    peak = 0;
  for (let k = 0; k < size; k++) {
    let energy = 0;
    const from = Math.max(1, k * hop),
      end = Math.min(channels[0].length, (k + 1) * hop);
    for (const a of channels)
      for (let i = from; i < end; i++) {
        const d = a[i] - a[i - 1];
        energy += d * d;
      }
    const current = Math.sqrt(energy);
    rise[k] = Math.max(0, current - previous);
    peak = Math.max(peak, rise[k]);
    previous = current;
  }
  const floor = Math.max(1e-7, peak * 0.0001, rise.slice().sort()[Math.floor(0.99 * size)] * 0.035);
  return { rise, hop, floor };
}

// Read at natural speed around each hit. The crossfade spans the old and
// new positions so the transient only sounds once.
export function lockDrums(channels, rate, bpm, downbeat, compact = false) {
  const n = channels[0].length;
  if (!n || !(bpm >= 20 && bpm <= 400) || !Number.isFinite(downbeat)) return channels;
  const { rise, hop, floor } = attacks(channels, rate);
  const natural = compact === 'natural';
  const beat = (rate * 60) / bpm,
    radius = Math.round(
      Math.min((natural ? 0.065 : compact ? 0.06 : 0.08) * rate, 0.24 * beat) / hop
    );
  // Leave small human timing differences alone. The original windows are
  // retained for recorded sets that predate the compact treatment.
  const marks = [];
  for (let frame = (downbeat * rate) % beat; frame < n; frame += beat) {
    const at = Math.round(frame),
      k = Math.round(frame / hop);
    let best = k,
      strength = 0;
    for (let i = Math.max(0, k - radius); i <= Math.min(rise.length - 1, k + radius); i++) {
      const score = rise[i] + 0.4 * ((rise[i - 1] || 0) + (rise[i + 1] || 0));
      if (score > strength) {
        best = i;
        strength = score;
      }
    }
    if (!(rise[best] >= floor)) continue;
    if (natural) {
      // A competing accent already on the beat should stay there.
      let local = 0;
      for (let j = Math.max(0, k - 4); j <= Math.min(rise.length - 1, k + 4); j++)
        local = Math.max(local, rise[j]);
      if (local > rise[best] * 0.9) continue;
    }
    const shift = best * hop - at;
    if (at < beat * 0.23 || n - at < beat * 0.23) continue;
    marks.push({ at, shift: Math.abs(shift) < hop * (compact ? 4 : 1.5) ? 0 : shift });
  }
  if (marks.every((m) => !m.shift)) return channels;
  const out = channels.map((x) => x.slice());
  // Keep the offbeats and the room tail in place. Only splice around a
  // displaced attack, covering both its old and its corrected position.
  const overlap = Math.round(rate * 0.012);
  for (const { at, shift } of marks) {
    if (!shift) continue;
    const pad = Math.round((compact ? 0.012 : 0.025) * rate);
    const from = Math.max(0, at + Math.min(0, shift) - pad - overlap);
    const end = Math.min(n, at + Math.max(0, shift) + pad + overlap);
    for (let i = from; i < end; i++) {
      const u = Math.min(1, (i - from) / overlap, (end - i) / overlap);
      const mix = u * u * (3 - 2 * u);
      for (let ch = 0; ch < channels.length; ch++) {
        const src = channels[ch];
        out[ch][i] = src[i] + mix * ((src[i + shift] || 0) - src[i]);
      }
    }
  }
  // Replace some of the attack contrast lost when a soft accent is moved.
  // Link gain across channels, keep headroom and leave full-level hits alone.
  const lead = Math.round(0.004 * rate),
    tail = Math.round(0.018 * rate);
  for (const { at, shift } of marks) {
    if (!shift) continue;
    let peak = 0;
    for (const a of out)
      for (let i = at - lead; i < at + tail; i++) peak = Math.max(peak, Math.abs(a[i]));
    const boost = Math.min(compact ? 0.12 : 0.4, 0.9 / peak - 1);
    if (!(boost > 0)) continue;
    for (let i = -lead; i < tail; i++) {
      const u = Math.min(1, i < 0 ? (i + lead) / lead : (tail - i) / (tail * 0.8));
      const gain = 1 + boost * u * u * (3 - 2 * u);
      for (const a of out) a[at + i] *= gain;
    }
  }
  return out;
}

// Match the source's energy envelope across three bands. This changes the
// dynamics of the stretched signal without resampling pitched material.
function bands(data, rate, fn) {
  const lo = 1 - Math.exp((-2 * Math.PI * 450) / rate),
    hi = 1 - Math.exp((-2 * Math.PI * 6600) / rate);
  for (let ch = 0; ch < data.length; ch++) {
    const a = data[ch];
    let bass = 0,
      body = 0;
    for (let i = 0; i < a.length; i++) {
      bass += lo * (a[i] - bass);
      body += hi * (a[i] - body);
      fn(i, bass, body - bass, a[i] - body, a);
    }
  }
}
export function restoreAttacks(source, out, rate, speed, pitch, focused = false) {
  if (speed === 1 || !out.length || pitch !== 0) return out;
  const hop = Math.round((focused ? 0.003 : 0.002) * rate),
    n = Math.ceil(out[0].length / hop);
  function power(data, step) {
    const e = new Float64Array((n + 2) * 3);
    bands(data, rate, (i, a, b, c) => {
      const j = Math.floor(i / step) * 3;
      e[j] += a * a;
      e[j + 1] += b * b;
      e[j + 2] += c * c;
    });
    return e;
  }
  const src = power(source, hop * speed),
    dst = power(out, hop);
  const gains = new Float64Array(dst.length);
  // Use less envelope correction in sustained bass and midrange. Keep
  // the high-band attack linked across channels without boosting above 6 dB.
  const weights = [0.12, 0.45, 1];
  for (let j = 0; j < n * 3; j++) {
    const prev = Math.max(j % 3, j - 3);
    const input = src[prev] + 2 * src[j] + src[j + 3],
      output = dst[prev] + 2 * dst[j] + dst[j + 3];
    const gain = Math.sqrt(((input * out.length) / source.length / speed + 1e-6) / (output + 1e-6));
    gains[j] = focused
      ? Math.max(0.33, Math.min(2, gain ** weights[j % 3]))
      : Math.max(0.2, Math.min(3, gain));
  }
  gains.set(gains.subarray(3 * n - 3, 3 * n), 3 * n);
  bands(out, rate, (i, a, b, c, data) => {
    const pos = Math.max(0, i / hop - 0.5),
      k = Math.floor(pos),
      mix = pos - k,
      j = k * 3;
    data[i] =
      (1 - mix) * (a * gains[j] + b * gains[j + 1] + c * gains[j + 2]) +
      mix * (a * gains[j + 3] + b * gains[j + 4] + c * gains[j + 5]);
  });
  return out;
}

// Anchor the whole song to a recurring drum accent. A strong accent may
// precede the downbeat reported by a full-mix tempo detector.
export function drumPhase(channels, rate, bpm, downbeat) {
  if (!channels?.length || !Number.isFinite(downbeat) || !(bpm >= 40 && bpm <= 240))
    return downbeat;
  const { rise, hop, floor } = attacks(channels, rate);
  const period = (60 * rate) / bpm / hop,
    first = (downbeat * rate) / hop;
  const bins = Math.round(period);
  const votes = new Float64Array(bins);
  let weight = 0;
  for (let i = 1; i < rise.length; i++) {
    if (rise[i] < floor) continue;
    const k = Math.round(((i - first) / period) * bins);
    const value = Math.min(rise[i], floor * 20);
    weight += value;
    for (let j = -6; j <= 6; j++)
      votes[(((k + j) % bins) + bins) % bins] += value * (1 - Math.abs(j) / 7);
  }
  let best = 0;
  for (let i = 1; i < bins; i++) if (votes[i] > votes[best]) best = i;
  if (!weight || votes[best] < Math.max((weight * 9) / bins, 6 * floor)) return downbeat;
  let offset = (((best > bins / 2 ? best - bins : best) / bins) * 60) / bpm;
  if (downbeat + offset < 0) offset += 60 / bpm;
  return downbeat + offset;
}

// Separate hits in a drum stem, at least 45 ms apart. Each mark is the start
// of the 2 ms step where the energy jumps.
export function drumHits(channels, rate) {
  const hop = Math.round(rate * 0.002),
    n = channels[0].length,
    size = Math.ceil(n / hop);
  const level = new Float32Array(size),
    rise = new Float32Array(size);
  for (let k = 0; k < size; k++) {
    let energy = 0;
    const end = Math.min(n, (k + 1) * hop);
    for (const a of channels)
      for (let i = Math.max(1, k * hop); i < end; i++) {
        const d = a[i] - a[i - 1];
        energy += d * d;
      }
    level[k] = Math.sqrt(energy);
    const before = Math.max(level[k - 1] || 0, level[k - 2] || 0, level[k - 3] || 0);
    if (level[k] > 1.5 * before) rise[k] = level[k] - before;
  }
  const floor = Math.max(1e-6, rise.slice().sort()[Math.floor(size * 0.99)] * 0.05);
  const gap = Math.round((0.045 * rate) / hop);
  const hits = [];
  for (let k = 0; k < size; k++) {
    if (!(rise[k] > floor)) continue;
    let top = true;
    for (let j = Math.max(0, k - gap); top && j <= Math.min(size - 1, k + gap); j++)
      top = rise[j] < rise[k] || (rise[j] === rise[k] && j >= k);
    if (top) hits.push(k * hop);
  }
  return hits;
}

// The stretcher softens an attack and can spread it ahead of the hit. Put the
// original samples back around each one, at the position the tempo gives it.
// The tail stays stretched. Only valid at the original key.
export function keepHits(source, out, rate, speed, pitch) {
  if (speed === 1 || pitch !== 0 || !out.length || !source[0]?.length) return out;
  const lead = Math.round(0.02 * rate),
    fadeIn = Math.round(0.006 * rate),
    hold = Math.round(0.006 * rate),
    fadeOut = Math.round(0.008 * rate);
  const hits = drumHits(source, rate);
  const at = hits.map((s) => Math.round(s / speed));
  for (let h = 0; h < hits.length; h++) {
    const shift = hits[h] - at[h];
    const from = Math.max(0, at[h] - lead);
    const end = Math.min(at[h] + hold + fadeOut, (at[h + 1] ?? Infinity) - lead, out[0].length);
    for (let i = from; i < end; i++) {
      const u = Math.min(1, (i - at[h] + lead) / fadeIn, (end - i) / fadeOut);
      const mix = u * u * (3 - 2 * u);
      for (let ch = 0; ch < out.length; ch++) {
        const src = source[ch] || source[0];
        out[ch][i] += mix * ((src[i + shift] || 0) - out[ch][i]);
      }
    }
  }
  return out;
}
