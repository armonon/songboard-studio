// Export: the studio's engine in a worker, fed the same messages as the live one.
import { createDirectEngine } from './directEngine.js';

let engine = null;
let queue = Promise.resolve();

self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type === 'init') {
        engine = await createDirectEngine(data.bytes, data.config);
        self.postMessage({ id: data.id });
      } else if (data.type === 'post') engine.post(data.message);
      else if (data.type === 'render') {
        const channels = engine.render(data.frames);
        self.postMessage(
          { id: data.id, channels, mirror: engine.mirror() },
          channels.map((channel) => channel.buffer)
        );
      }
    } catch (error) {
      self.postMessage({ id: data.id, error: String(error?.message || error) });
    }
  });
};
