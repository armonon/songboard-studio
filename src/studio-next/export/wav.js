// Stereo WAV, 24-bit or 32-bit float, with the title and artist in a LIST/INFO chunk.

const text = new TextEncoder();

function infoChunk(tags) {
  const entries = Object.entries(tags).filter(([, value]) => value);
  if (!entries.length) return new Uint8Array(0);
  const parts = entries.map(([key, value]) => {
    const bytes = text.encode(`${value}\0`);
    const part = new Uint8Array(8 + bytes.length + (bytes.length % 2));
    part.set(text.encode(key), 0);
    new DataView(part.buffer).setUint32(4, bytes.length, true);
    part.set(bytes, 8);
    return part;
  });
  const size = 4 + parts.reduce((sum, p) => sum + p.length, 0);
  const chunk = new Uint8Array(8 + size);
  chunk.set(text.encode('LIST'), 0);
  new DataView(chunk.buffer).setUint32(4, size, true);
  chunk.set(text.encode('INFO'), 8);
  let at = 12;
  for (const part of parts) {
    chunk.set(part, at);
    at += part.length;
  }
  return chunk;
}

/** `bits`: 24 (whole numbers) or 32 (float). Returns the file's bytes. */
export function writeWav({ l, r }, rate, { bits = 24, title, artist } = {}) {
  const float = bits === 32;
  const width = float ? 4 : 3;
  const frames = l.length;
  const info = infoChunk({ INAM: title, IART: artist });
  const dataSize = frames * 2 * width;
  const bytes = new Uint8Array(12 + 24 + info.length + 8 + dataSize + (dataSize % 2));
  const view = new DataView(bytes.buffer);
  const tag = (at, value) => bytes.set(text.encode(value), at);
  tag(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, float ? 3 : 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2 * width, true);
  view.setUint16(32, 2 * width, true);
  view.setUint16(34, bits, true);
  bytes.set(info, 36);
  let at = 36 + info.length;
  tag(at, 'data');
  view.setUint32(at + 4, dataSize, true);
  at += 8;
  for (let i = 0; i < frames; i += 1) {
    for (const channel of [l, r]) {
      if (float) view.setFloat32(at, channel[i], true);
      else {
        const v = Math.max(-8388608, Math.min(8388607, Math.round(channel[i] * 8388608)));
        bytes[at] = v & 255;
        bytes[at + 1] = (v >> 8) & 255;
        bytes[at + 2] = (v >> 16) & 255;
      }
      at += width;
    }
  }
  return bytes;
}

/** Reads a file writeWav made (or any plain stereo or mono 24-bit / float WAV). */
export function readWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file.');
  let format;
  let channels;
  let rate;
  let bits;
  const tags = {};
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') {
      format = view.getUint16(at + 8, true);
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
    } else if (tag(at) === 'LIST' && tag(at + 8) === 'INFO') {
      for (let i = at + 12; i + 8 <= at + 8 + size; ) {
        const n = view.getUint32(i + 4, true);
        tags[tag(i)] = new TextDecoder().decode(bytes.subarray(i + 8, i + 8 + n - 1));
        i += 8 + n + (n % 2);
      }
    } else if (tag(at) === 'data') {
      const width = bits / 8;
      const frames = size / (channels * width);
      const data = [new Float32Array(frames), new Float32Array(frames)];
      let p = at + 8;
      for (let i = 0; i < frames; i += 1) {
        for (let c = 0; c < channels; c += 1) {
          if (format === 3) data[c][i] = view.getFloat32(p, true);
          else if (bits === 24) {
            data[c][i] =
              (bytes[p] | (bytes[p + 1] << 8) | ((bytes[p + 2] << 24) >> 8) | 0) / 8388608;
          } else throw new Error('Only 24-bit and float WAV.');
          p += width;
        }
      }
      return { l: data[0], r: channels > 1 ? data[1] : data[0], rate, bits, tags };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('The WAV file has no sound in it.');
}
