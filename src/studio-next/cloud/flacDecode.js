// Reads back what export/flac.js writes (RFC 9639: constant, verbatim, fixed and LPC blocks,
// Rice coded; no wasted bits, no escaped partitions). The browser's own decoder is not used:
// it gives floats at its own rate, and these must come back to the bit.
function reader(bytes, at) {
  let bit = at * 8;
  const one = () => {
    if (bit >= bytes.length * 8) throw new Error('The audio data ends too soon.');
    const value = (bytes[bit >> 3] >> (7 - (bit & 7))) & 1;
    bit += 1;
    return value;
  };
  const read = (n) => {
    let value = 0;
    for (let i = 0; i < n; i += 1) value = value * 2 + one();
    return value;
  };
  return {
    read,
    signed: (n) => {
      const value = read(n);
      return value >= 2 ** (n - 1) ? value - 2 ** n : value;
    },
    unary: () => {
      let zeros = 0;
      while (!one()) zeros += 1;
      return zeros;
    },
    align: () => (bit = Math.ceil(bit / 8) * 8),
    get byte() {
      return bit / 8;
    },
  };
}

const FIXED = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];

function subframe(r, size, width) {
  r.read(1);
  const code = r.read(6);
  r.read(1);
  const out = new Int32Array(size);
  if (code === 0) return out.fill(r.signed(width));
  if (code === 1) {
    for (let i = 0; i < size; i += 1) out[i] = r.signed(width);
    return out;
  }
  const lpc = code >= 32;
  const order = lpc ? code - 31 : code - 8;
  for (let i = 0; i < order; i += 1) out[i] = r.signed(width);
  let q = FIXED[order];
  let scale = 1;
  if (lpc) {
    const precision = r.read(4) + 1;
    scale = 2 ** r.signed(5);
    q = Array.from({ length: order }, () => r.signed(precision));
  }
  const wide = r.read(2) ? 5 : 4;
  const partitions = r.read(4);
  let at = order;
  for (let p = 0; p < 1 << partitions; p += 1) {
    const k = r.read(wide);
    const count = (size >> partitions) - (p ? 0 : order);
    for (let i = 0; i < count; i += 1, at += 1) {
      const u = r.unary() * 2 ** k + r.read(k);
      let sum = 0;
      for (let j = 0; j < order; j += 1) sum += q[j] * out[at - 1 - j];
      out[at] = (u % 2 ? -(u + 1) / 2 : u / 2) + Math.floor(sum / scale);
    }
  }
  return out;
}

/** The left channel of the file as whole numbers, and their width: 16 or 24 bits. */
export function decodeFlacLeft(bytes) {
  let at = 4;
  for (let last = false; !last; ) {
    last = bytes[at] >= 128;
    at += 4 + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
  }
  const blocks = [];
  const r = reader(bytes, at);
  let bits = 24;
  while (r.byte < bytes.length) {
    if (r.read(16) !== 0xfff8) throw new Error('This is not the audio it says it is.');
    const sizeCode = r.read(4);
    r.read(4);
    const assignment = r.read(4);
    const depth = r.read(3) === 4 ? 16 : 24;
    bits = depth;
    r.read(1);
    let first = r.read(8);
    for (let mask = 0x80; first & mask && mask > 1; mask >>= 1) if (mask < 0x80) r.read(8);
    const size = sizeCode === 7 ? r.read(16) + 1 : 4096;
    r.read(8);
    const a = subframe(r, size, depth + (assignment === 9 ? 1 : 0));
    const b = subframe(r, size, depth + (assignment === 8 || assignment === 10 ? 1 : 0));
    r.align();
    r.read(16);
    // a, b: left and right; left and side; side and right; or middle and side.
    blocks.push(
      assignment === 9
        ? a.map((side, i) => side + b[i])
        : assignment === 10
          ? a.map((mid, i) => (mid * 2 + (b[i] & 1) + b[i]) >> 1)
          : a
    );
  }
  const out = new Int32Array(blocks.reduce((n, x) => n + x.length, 0));
  let to = 0;
  for (const block of blocks) {
    out.set(block, to);
    to += block.length;
  }
  return { samples: out, bits };
}
