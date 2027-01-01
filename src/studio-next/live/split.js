// Only imported by explicitly enabled local builds. The beta excludes the model client.
import { StemSeparatorClient } from '../../utils/stemSeparatorClient.js';
import { SAMPLE_RATE } from '../../utils/stemSeparator.js';
import { STEMS } from './setFormat.js';
import { rate, song } from './sources.js';
import { read, cacheParts } from './store.js';

async function resample(channels) {
  const length = channels[0].length;
  const context = new OfflineAudioContext(2, Math.ceil((length * rate) / SAMPLE_RATE), rate);
  const source = context.createBufferSource();
  source.buffer = context.createBuffer(2, length, SAMPLE_RATE);
  channels.forEach((channel, i) => source.buffer.copyToChannel(channel, i));
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}

export async function split(asset, position, signal, progress) {
  const key = 'split-v1/' + asset.meta.hash;
  let parts = await read(key, 'sources');
  if (!parts) {
    const original = asset.parts[0],
      length = original[0].length;
    const ctx = new OfflineAudioContext(2, Math.ceil((length * SAMPLE_RATE) / rate), SAMPLE_RATE);
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(original.length, length, rate);
    original.forEach((a, i) => src.buffer.copyToChannel(a, i));
    src.connect(ctx.destination);
    src.start();
    const audio = await ctx.startRendering();
    const chunk = 30 * SAMPLE_RATE,
      margin = SAMPLE_RATE;
    const count = Math.ceil(audio.length / chunk);
    const first = Math.max(0, Math.min(count - 1, Math.floor(position / rate / 30)));
    parts = STEMS.map(() => [new Float32Array(length), new Float32Array(length)]);
    const client = new StemSeparatorClient();
    try {
      for (let j = 0; j < count; j++) {
        signal.throwIfAborted();
        const index = (j + first) % count;
        const from = Math.max(0, index * chunk - margin),
          to = Math.min(audio.length, (index + 1) * chunk + margin);
        const channel = (c) => audio.getChannelData(c).slice(from, to);
        const output = await client.separate(
          { left: channel(0), right: channel(1), channels: 2, live: true },
          STEMS,
          signal,
          ({ message, progress: part }) => {
            // Opening the model is reported the same way, and is not part of the song.
            if (part && message.startsWith('Separating')) progress((j + part) / count);
          }
        );
        for (const [i, id] of STEMS.entries()) {
          const found = output.find((o) => o.id === id);
          if (!found) throw Error('Missing stem: ' + id);
          signal.throwIfAborted();
          const buf = await resample(found.pcm);
          const offset = index * 30 * rate,
            skip = index ? rate : 0;
          parts[i].forEach((a, c) =>
            a.set(
              buf
                .getChannelData(Math.min(c, buf.numberOfChannels - 1))
                .subarray(skip, skip + Math.min(length - offset, 30 * rate)),
              offset
            )
          );
        }
        progress((j + 1) / count);
      }
      await cacheParts(key, parts);
    } finally {
      client.dispose();
    }
  }
  return song(asset.meta.name, parts, { ...asset.meta, downbeat: asset.meta.map[0][1] });
}
