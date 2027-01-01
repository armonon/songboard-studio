// Index supplied vocal stems once at 20 bins/second. This measures energy,
// not lyrics or the identity of the person singing.
export function vocalIndex(channels, rate) {
  if (!channels?.length) return null;
  const stride = Math.max(1, Math.round(rate / 20)),
    n = Math.ceil(channels[0].length / stride);
  const rms = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const start = i * stride,
      end = Math.min(start + stride, channels[0].length);
    let power = 0;
    for (const channel of channels)
      for (let j = start; j < end; j++) power += channel[j] * channel[j];
    rms[i] = Math.sqrt(power / ((end - start) * channels.length));
    peak = Math.max(peak, rms[i]);
  }
  const output = new Uint8Array(n);
  const threshold = Math.max(0.002, peak * 10 ** (-28 / 20));
  let run = 0;
  for (let i = 0; i < n; i++) {
    run = rms[i] > threshold ? run + 1 : 0;
    if (run === 3) output.fill(1, i - 2, i + 1);
    if (run > 3) output[i] = 1;
  }
  return output;
}
export function bothSing(a, b, posA, posB, rate, bpm) {
  if (!a || !b || !(bpm > 0)) return null;
  const startA = Math.floor((posA * 20) / rate),
    startB = Math.floor((posB * 20) / rate);
  if (a[startA] && b[startB]) return null;
  const bar = 4800 / bpm;
  let run = 0;
  for (let j = 0; j <= 8 * bar + 5; j++) {
    run = a[startA + j] && b[startB + j] ? run + 1 : 0;
    if (run === 6) return Math.ceil((j - 5) / bar);
  }
  return null;
}
