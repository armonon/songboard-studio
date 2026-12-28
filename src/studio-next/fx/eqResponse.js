// The EQ's curve in dB, worked out from its settings, for drawing. The same filters as
// wasm/dsp/src/fx_eq.h and fx_common.h (state variable filters after A. Simper's equations);
// fx.test.js holds it against what the module really does. Dynamic bands are drawn at their
// full gain.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const warp = (rate, f) => Math.tan((Math.PI * clamp(f, 10, rate * 0.45)) / rate);

/** |H| of one section, out = m0*x + m1*band + m2*low, at s = j*w. */
function gain({ g, k, m0, m1, m2 }, rate, hz) {
  const w = Math.tan((Math.PI * hz) / rate) / g;
  const re = 1 - w * w;
  const im = k * w;
  const nRe = m0 * re + m2;
  const nIm = m0 * im + m1 * w;
  return Math.hypot(nRe, nIm) / Math.hypot(re, im);
}

const Q = 0.707;

function sections(v, rate) {
  const list = [];
  if (v.hpf > 21) {
    list.push({ g: warp(rate, v.hpf), k: 1 / Q, m0: 1, m1: -1 / Q, m2: -1 });
  }
  if (v.lpf < 19900) list.push({ g: warp(rate, v.lpf), k: 1 / Q, m0: 0, m1: 0, m2: 1 });
  {
    const A = 10 ** (v.lowShelfGain / 40);
    const k = 1 / Q;
    list.push({
      g: warp(rate, v.lowShelfFreq) / Math.sqrt(A),
      k,
      m0: 1,
      m1: k * (A - 1),
      m2: A * A - 1,
    });
  }
  for (const b of [1, 2, 3]) {
    const A = 10 ** (v[`g${b}`] / 40);
    const k = 1 / (v[`q${b}`] * A);
    list.push({ g: warp(rate, v[`f${b}`]), k, m0: 1, m1: k * (A * A - 1), m2: 0 });
  }
  {
    const A = 10 ** (v.highShelfGain / 40);
    const k = 1 / Q;
    list.push({
      g: warp(rate, v.highShelfFreq) * Math.sqrt(A),
      k,
      m0: A * A,
      m1: k * (1 - A) * A,
      m2: 1 - A * A,
    });
  }
  return list;
}

/**
 * `values`: the EQ's parameters by id. `frequencies`: Hz, below half the rate.
 * Returns the gain in dB at each frequency.
 */
export function eqResponse(values, frequencies, rate = 48000) {
  const list = sections(values, rate);
  return frequencies.map((hz) =>
    list.reduce((db, s) => db + 20 * Math.log10(Math.max(1e-9, gain(s, rate, hz))), values.output)
  );
}
