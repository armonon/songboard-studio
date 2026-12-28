// A FLAC encoder (RFC 9639), written here: stereo, 16 or 24 bit. Each block is tried as a
// constant, with the four fixed predictors and with linear prediction up to order 12; the
// left-over is Rice coded; the two sides are stored as they are, or as one of them (or their
// middle) and their difference, whichever is smallest. Lossless: what goes in comes out.
//
// All sums stay whole numbers far below 2^53, so plain numbers are exact.
import { md5 } from './md5.js';

const BLOCK = 4096;
const MAX_ORDER = 12;
const PRECISION = 14; // bits of a quantised prediction coefficient
const RATES = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7 };
Object.assign(RATES, { 32000: 8, 44100: 9, 48000: 10, 96000: 11 });

const crcTable = (poly, width) => {
  const top = 1 << (width - 1);
  const mask = (1 << width) - 1;
  return Array.from({ length: 256 }, (_, i) => {
    let c = i << (width - 8);
    for (let bit = 0; bit < 8; bit += 1) c = c & top ? ((c << 1) ^ poly) & mask : (c << 1) & mask;
    return c;
  });
};
const CRC8 = crcTable(0x07, 8);
const CRC16 = crcTable(0x8005, 16);

/** Bits, most significant first, into a growing array of bytes. */
class Bits {
  constructor() {
    this.bytes = new Uint8Array(1 << 16);
    this.length = 0;
    this.held = 0;
    this.count = 0;
  }
  byte(value) {
    if (this.length === this.bytes.length) {
      const more = new Uint8Array(this.length * 2);
      more.set(this.bytes);
      this.bytes = more;
    }
    this.bytes[this.length] = value;
    this.length += 1;
  }
  /** The low `n` bits of `value` (two's complement for a negative one), n up to 32. */
  put(value, n) {
    if (n > 16) {
      this.put(Math.floor(value / 65536), n - 16);
      this.put(value, 16);
      return;
    }
    this.held = (this.held << n) | (value & ((1 << n) - 1));
    this.count += n;
    while (this.count >= 8) {
      this.count -= 8;
      this.byte((this.held >> this.count) & 255);
    }
    this.held &= (1 << this.count) - 1;
  }
  /** `n` zeros then a one. */
  unary(n) {
    for (let left = n; left >= 16; left -= 16) this.put(0, 16);
    this.put(1, (n % 16) + 1);
  }
  align() {
    if (this.count) this.put(0, 8 - this.count);
  }
  take() {
    return this.bytes.slice(0, this.length);
  }
}

const folded = (v) => (v >= 0 ? 2 * v : -2 * v - 1);

/**
 * The cheapest Rice coding of a block's left-over: partition order and one parameter each.
 * The size is worked out from each partition's sum, which never comes out smaller than what
 * gets written.
 */
function riceplan(left, order, size) {
  let most = 0;
  while (most < 6 && size % (2 << most) === 0 && size >> (most + 1) > order) most += 1;
  // Sums of the finest partitions; coarser ones add neighbours.
  let sums = new Float64Array(1 << most);
  const finest = size >> most;
  for (let p = 0, at = 0; p < sums.length; p += 1) {
    const end = (p + 1) * finest - order;
    let sum = 0;
    for (; at < end; at += 1) {
      const v = left[at];
      sum += v >= 0 ? 2 * v : -2 * v - 1;
    }
    sums[p] = sum;
  }
  let best = null;
  for (let partitions = most; partitions >= 0; partitions -= 1) {
    const each = size >> partitions;
    const params = new Array(sums.length);
    let bits = 0;
    let wide = 4;
    for (let p = 0; p < sums.length; p += 1) {
      const count = p === 0 ? each - order : each;
      const sum = sums[p];
      // The best parameter is near log2 of the mean.
      let guess = 0;
      for (let step = 2; step * count <= sum && guess < 30; step *= 2) guess += 1;
      let cost = count * (guess + 1) + Math.floor(sum / 2 ** guess);
      let param = guess;
      for (let k = guess - 1; k <= guess + 1; k += 2) {
        if (k < 0 || k > 30) continue;
        const total = count * (k + 1) + Math.floor(sum / 2 ** k);
        if (total < cost) {
          cost = total;
          param = k;
        }
      }
      params[p] = param;
      if (param > 14) wide = 5;
      bits += cost;
    }
    bits += 6 + params.length * wide;
    if (!best || bits < best.bits) best = { bits, partitions, params, wide };
    if (partitions) {
      const merged = new Float64Array(sums.length / 2);
      for (let p = 0; p < merged.length; p += 1) merged[p] = sums[2 * p] + sums[2 * p + 1];
      sums = merged;
    }
  }
  return best;
}

/** The left-over of each fixed predictor, from order 0 to 4: each the difference of the last. */
function fixedResiduals(x) {
  const all = [x];
  for (let order = 1; order <= 4 && order < x.length; order += 1) {
    const last = all[order - 1];
    const next = new Float64Array(last.length - 1);
    for (let i = 0; i < next.length; i += 1) next[i] = last[i + 1] - last[i];
    all.push(next);
  }
  return all;
}

/** Prediction coefficients of every order up to 12, from the windowed block (Levinson). */
function predictors(x) {
  const n = x.length;
  const windowed = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = (2 * i) / (n - 1) - 1;
    windowed[i] = x[i] * (1 - t * t); // Welch
  }
  const r = new Float64Array(MAX_ORDER + 1);
  for (let lag = 0; lag <= MAX_ORDER; lag += 1) {
    for (let i = lag; i < n; i += 1) r[lag] += windowed[i] * windowed[i - lag];
  }
  const found = [];
  if (!(r[0] > 0)) return found;
  let a = [];
  let error = r[0];
  for (let order = 1; order <= MAX_ORDER; order += 1) {
    let k = r[order];
    for (let j = 0; j < order - 1; j += 1) k -= a[j] * r[order - 1 - j];
    k /= error;
    if (!Number.isFinite(k)) break;
    a = [...a.map((v, j) => v - k * a[order - 2 - j]), k];
    error *= 1 - k * k;
    found.push({ a, error: error / n });
    if (!(error > 0)) break;
  }
  return found;
}

/** Coefficients as whole numbers and a shift, or null when they do not fit. */
function quantise(a) {
  const largest = Math.max(...a.map(Math.abs));
  if (!(largest > 0)) return null;
  let shift = PRECISION - 2 - Math.floor(Math.log2(largest));
  shift = Math.min(15, shift);
  if (shift < 0) return null;
  const limit = 2 ** (PRECISION - 1);
  let carried = 0;
  const q = a.map((v) => {
    carried += v * 2 ** shift;
    const whole = Math.max(-limit, Math.min(limit - 1, Math.round(carried)));
    carried -= whole;
    return whole;
  });
  return { q, shift };
}

function lpcResidual(x, { q, shift }) {
  const order = q.length;
  const scale = 2 ** shift;
  const out = new Float64Array(x.length - order);
  for (let i = order; i < x.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < order; j += 1) sum += q[j] * x[i - 1 - j];
    out[i - order] = x[i] - Math.floor(sum / scale);
  }
  return out;
}

/** The smallest way found to write one channel of a block, each sample `width` bits wide. */
function subframe(x, width) {
  const size = x.length;
  let same = 1;
  while (same < size && x[same] === x[0]) same += 1;
  if (same === size) return { type: 'constant', bits: 8 + width, x, width };
  let best = { type: 'verbatim', bits: 8 + size * width, x, width };
  const consider = (type, order, left, extra, more) => {
    // What a decoder holds in 32 bits.
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] > 2147483647 || left[i] < -2147483647) return;
    }
    const plan = riceplan(left, order, size);
    const bits = 8 + order * width + extra + plan.bits;
    if (bits < best.bits) best = { type, order, left, plan, bits, x, width, ...more };
  };
  // The fixed predictor with the smallest left-over.
  const fixed = fixedResiduals(x).map((left, order) => {
    let sum = 0;
    for (let i = 0; i < left.length; i += 1) sum += Math.abs(left[i]);
    return { order, left, sum };
  });
  const smallest = fixed.reduce((a, b) => (b.sum < a.sum ? b : a));
  consider('fixed', smallest.order, smallest.left, 0);
  if (size > 2 * MAX_ORDER) {
    const all = predictors(x);
    // Trying every order costs more than it saves: take the two that look cheapest.
    const likely = all
      .map(({ a, error }) => ({
        a,
        guess: (size / 2) * Math.log2(Math.max(error, 1e-9)) + a.length * (width + PRECISION),
      }))
      .sort((p, o) => p.guess - o.guess)
      .slice(0, 2);
    for (const { a } of likely) {
      const c = quantise(a);
      if (c) consider('lpc', a.length, lpcResidual(x, c), 9 + a.length * PRECISION, c);
    }
  }
  return best;
}

function write(bits, s) {
  const code = { constant: 0, verbatim: 1, fixed: 8 + s.order, lpc: 31 + s.order }[s.type];
  bits.put(code << 1, 8);
  if (s.type === 'constant') {
    bits.put(s.x[0], s.width);
    return;
  }
  if (s.type === 'verbatim') {
    for (const v of s.x) bits.put(v, s.width);
    return;
  }
  for (let i = 0; i < s.order; i += 1) bits.put(s.x[i], s.width);
  if (s.type === 'lpc') {
    bits.put(PRECISION - 1, 4);
    bits.put(s.shift, 5);
    for (const q of s.q) bits.put(q, PRECISION);
  }
  const { partitions, params, wide } = s.plan;
  bits.put(wide === 5 ? 1 : 0, 2);
  bits.put(partitions, 4);
  const each = s.x.length >> partitions;
  let at = 0;
  params.forEach((k, p) => {
    bits.put(k, wide);
    const count = p === 0 ? each - s.order : each;
    const step = 2 ** k;
    for (let i = at; i < at + count; i += 1) {
      const u = folded(s.left[i]);
      bits.unary(Math.floor(u / step));
      if (k) bits.put(u % step, k);
    }
    at += count;
  });
}

/** The frame number, coded as UTF-8 codes a character. */
function utf8(value) {
  if (value < 128) return [value];
  const out = [];
  let rest = value;
  let room = 63;
  while (rest > room) {
    out.unshift(0x80 | (rest & 63));
    rest = Math.floor(rest / 64);
    room >>= 1;
  }
  out.unshift(((0xff << (7 - out.length)) & 0xff) | rest);
  return out;
}

function frame(number, left, right, depth, rate) {
  const size = left.length;
  const side = new Float64Array(size);
  const mid = new Float64Array(size);
  for (let i = 0; i < size; i += 1) {
    side[i] = left[i] - right[i];
    mid[i] = Math.floor((left[i] + right[i]) / 2);
  }
  const l = subframe(left, depth);
  const r = subframe(right, depth);
  const m = subframe(mid, depth);
  const s = subframe(side, depth + 1);
  const ways = [
    [1, l, r],
    [8, l, s],
    [9, s, r],
    [10, m, s],
  ];
  const [assignment, a, b] = ways.reduce((best, way) =>
    way[1].bits + way[2].bits < best[1].bits + best[2].bits ? way : best
  );
  const bits = new Bits();
  bits.put(0xfff8, 16);
  bits.put(size === BLOCK ? 12 : 7, 4);
  bits.put(RATES[rate] ?? 0, 4);
  bits.put(assignment, 4);
  bits.put(depth === 16 ? 4 : 6, 3);
  bits.put(0, 1);
  for (const byte of utf8(number)) bits.put(byte, 8);
  if (size !== BLOCK) bits.put(size - 1, 16);
  let crc = 0;
  for (let i = 0; i < bits.length; i += 1) crc = CRC8[crc ^ bits.bytes[i]];
  bits.put(crc, 8);
  write(bits, a);
  write(bits, b);
  bits.align();
  let sum = 0;
  for (let i = 0; i < bits.length; i += 1) {
    sum = ((sum << 8) & 0xffff) ^ CRC16[(sum >> 8) ^ bits.bytes[i]];
  }
  bits.put(sum, 16);
  return bits.take();
}

/** The names a player shows (a Vorbis comment block's body). */
function comments(tags) {
  const text = new TextEncoder();
  const vendor = text.encode('Songboard');
  const lines = Object.entries(tags)
    .filter(([, value]) => value)
    .map(([key, value]) => text.encode(`${key.toUpperCase()}=${value}`));
  const size = 8 + vendor.length + lines.reduce((sum, line) => sum + 4 + line.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const string = (value) => {
    view.setUint32(at, value.length, true);
    out.set(value, at + 4);
    at += 4 + value.length;
  };
  string(vendor);
  view.setUint32(at, lines.length, true);
  at += 4;
  lines.forEach(string);
  return out;
}

/**
 * `channels`: [left, right] as whole numbers within `bits` (16 or 24). Returns the file's bytes.
 */
export function encodeFlac([left, right], rate, { bits = 24, title, artist } = {}) {
  const total = left.length;
  const width = bits / 8;
  const raw = new Uint8Array(total * 2 * width);
  let at = 0;
  for (let i = 0; i < total; i += 1) {
    for (const v of [left[i], right[i]]) {
      for (let byte = 0; byte < width; byte += 1) raw[at + byte] = (v >> (8 * byte)) & 255;
      at += width;
    }
  }

  const frames = [];
  for (let from = 0, n = 0; from < total; from += BLOCK, n += 1) {
    const to = Math.min(total, from + BLOCK);
    const block = (x) => Float64Array.from(x.subarray(from, to));
    frames.push(frame(n, block(left), block(right), bits, rate));
  }
  const sizes = frames.map((f) => f.length);

  const info = new Bits();
  info.put(BLOCK, 16);
  info.put(BLOCK, 16);
  info.put(sizes.length ? sizes.reduce((a, b) => Math.min(a, b)) : 0, 24);
  info.put(sizes.length ? sizes.reduce((a, b) => Math.max(a, b)) : 0, 24);
  info.put(rate, 20);
  info.put(1, 3); // two channels
  info.put(bits - 1, 5);
  info.put(Math.floor(total / 2 ** 32), 4);
  info.put(total % 2 ** 32, 32);
  for (const byte of md5(raw)) info.put(byte, 8);

  const block = (type, body, last) => {
    const head = Uint8Array.of(
      (last ? 0x80 : 0) | type,
      (body.length >> 16) & 255,
      (body.length >> 8) & 255,
      body.length & 255
    );
    return [head, body];
  };
  const parts = [
    new TextEncoder().encode('fLaC'),
    ...block(0, info.take(), false),
    ...block(4, comments({ title, artist }), true),
    ...frames,
  ];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let place = 0;
  for (const part of parts) {
    out.set(part, place);
    place += part.length;
  }
  return out;
}
