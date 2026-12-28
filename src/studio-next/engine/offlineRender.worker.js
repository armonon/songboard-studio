// Offline render: the same engine file, the same scene and commands, as fast as it will go.
// Also the source of the engine-cost figure when the page has no fine clock on the audio
// thread: block times here are averages over groups of 40 blocks, because a worker's own
// clock is coarse unless the page is cross-origin isolated.
import { buildScene, makeSource } from './benchScene.js';
import { createEngine, instantiate, render, writeSource } from './engineRuntime.js';
import { M } from './engineProtocol.js';

self.onmessage = async ({ data }) => {
  try {
    const module = await WebAssembly.compile(data.bytes);
    const x = instantiate(module);
    const scene = buildScene(data.options);
    const engine = createEngine(x, scene.config);
    for (const { slot, kind } of scene.sources)
      writeSource(x, engine, slot, makeSource(kind, scene.config.sampleRate).channels);
    const frames = data.frames;
    const group = 40;
    const groups = [];
    let count = 0;
    let started = 0;
    const startedAll = performance.now();
    const result = render(x, engine, scene.commands, frames, {
      // Called before and after every block: time whole groups, not single blocks.
      time: () => {
        count += 1;
        if (count % (2 * group) === 1) started = performance.now();
        else if (count % (2 * group) === 0) groups.push((performance.now() - started) / group);
        return 0;
      },
    });
    const seconds = (performance.now() - startedAll) / 1000;
    groups.sort((a, b) => a - b);
    const at = (share) => groups[Math.min(groups.length - 1, Math.floor(share * groups.length))];
    self.postMessage(
      {
        left: data.keepAudio ? result.left : null,
        right: data.keepAudio ? result.right : null,
        seconds,
        audioSeconds: frames / scene.config.sampleRate,
        blockMs: groups.length ? { p50: at(0.5), p95: at(0.95), max: at(1) } : null,
        latency: result.mirror[M.latency],
        droppedFrames: result.mirror[M.droppedFrames],
        fxRefused: result.mirror[M.fxRefused],
        engineBytes: x.sat_engine_memory_bytes(engine),
      },
      data.keepAudio ? [result.left.buffer, result.right.buffer] : []
    );
  } catch (error) {
    self.postMessage({ error: String(error?.message || error) });
  }
};
