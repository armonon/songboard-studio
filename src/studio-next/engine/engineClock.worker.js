// The fine clock for the audio thread: this worker does nothing but write the time into a
// shared buffer until the page ends it. It keeps one processor core busy, so it only runs
// during a timed run, and only when the page is cross-origin isolated.
self.onmessage = ({ data }) => {
  const shared = new Float64Array(data.buffer);
  for (;;) shared[0] = performance.now();
};
