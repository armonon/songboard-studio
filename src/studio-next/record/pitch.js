// The tuner's ear: the pitch of a short stretch of one string. Normalised difference
// (the YIN method without the refinements), 60 to 500 Hz.

export const STRINGS = [
  { name: 'E', string: 6, hz: 82.41 },
  { name: 'A', string: 5, hz: 110 },
  { name: 'D', string: 4, hz: 146.83 },
  { name: 'G', string: 3, hz: 196 },
  { name: 'B', string: 2, hz: 246.94 },
  { name: 'E', string: 1, hz: 329.63 },
];

/** Hz, or null when there is no clear note. */
export function detectPitch(data, rate) {
  const max = Math.floor(rate / 60);
  const min = Math.floor(rate / 500);
  const size = data.length - max;
  if (size < max) return null;
  let power = 0;
  for (let i = 0; i < size; i += 1) power += data[i] * data[i];
  if (power / size < 1e-5) return null;
  const d = new Float32Array(max + 1);
  let sum = 0;
  for (let lag = 1; lag <= max; lag += 1) {
    let total = 0;
    for (let i = 0; i < size; i += 1) {
      const diff = data[i] - data[i + lag];
      total += diff * diff;
    }
    sum += total;
    d[lag] = sum ? (total * lag) / sum : 1;
  }
  for (let lag = min; lag < max; lag += 1) {
    if (d[lag] > 0.15) continue;
    while (lag + 1 < max && d[lag + 1] < d[lag]) lag += 1;
    const [a, b, c] = [d[lag - 1], d[lag], d[lag + 1]];
    const bend = a - 2 * b + c;
    return rate / (lag + (bend ? (a - c) / (2 * bend) : 0));
  }
  return null;
}

export const cents = (hz, target) => 1200 * Math.log2(hz / target);

export const nearestString = (hz) =>
  STRINGS.reduce((best, s) =>
    Math.abs(cents(hz, s.hz)) < Math.abs(cents(hz, best.hz)) ? s : best
  );
