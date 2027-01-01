// Keep the original float takes for export. Transfer a smaller worklet copy
// only if every sample is exactly representable as signed PCM16.
export function pack(channels) {
  if (!channels) return channels;
  const result = [];
  for (const channel of channels) {
    // Reject resampled float data before reserving a large temporary array.
    for (let i = 0; i < Math.min(256, channel.length); i++) {
      const sample = channel[i] * 32768;
      if (!Number.isInteger(sample) || sample < -32768 || sample > 32767) return channels;
    }
    const packed = new Int16Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i] * 32768;
      packed[i] = sample;
      if (packed[i] !== sample) return channels;
    }
    result.push(packed);
  }
  return result;
}
