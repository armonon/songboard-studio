// Read browser estimates only. No test tone or recording permission is needed.
export function outputStatus(ctx) {
  if (!ctx || ctx.state !== 'running') return null;
  const stats = ctx.playbackStats ?? ctx.playoutStats;
  const output = ctx.outputLatency || stats?.averageLatency;
  const drops = stats?.underrunEvents;
  return {
    ms: Number.isFinite(output) && output > 0 ? (output + (ctx.baseLatency || 0)) * 1000 : null,
    drops: Number.isFinite(drops) ? drops : null,
  };
}
export async function chooseOutput(ctx, media) {
  if (!media?.selectAudioOutput || !ctx?.setSinkId)
    throw Error('Choose an audio output in your system sound settings.');
  try {
    const device = await media.selectAudioOutput();
    await ctx.setSinkId(device.deviceId);
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  }
}

// Web Audio fixes the latency hint when a context opens. Never rebuild a
// running context or discard a loaded set to apply a buffer preference.
const preference = 'songboard.live.buffer';
export function readBuffer() {
  try {
    return globalThis.localStorage.getItem(preference) === '512' ? 512 : 128;
  } catch {
    return 128;
  }
}
export function saveBuffer(frames) {
  try {
    globalThis.localStorage.setItem(preference, frames === 512 ? '512' : '128');
    return true;
  } catch {
    return false;
  }
}
