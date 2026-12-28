// A scripted recorder with the browser recorder's calls, for tests. Nothing is heard: `set`
// changes what it reports, `take(seconds)` says what the next stop() gives.
export function fakeRecorder({ rate = 100 } = {}) {
  let state = {
    mic: 'ready',
    inputs: [{ id: 'mic', label: 'Test microphone' }],
    inputId: 'mic',
    input: 'Test microphone',
    outputs: [],
    outputId: '',
    output: 'Test speakers',
    canChooseOutput: false,
    level: 0.4,
    hold: 0.6,
    over: false,
    hear: false,
    recording: false,
    wave: [],
    gaps: 0,
    error: null,
    timing: { phase: 'idle', ms: null },
    freeMinutes: 600,
    buffers: new Map(),
  };
  const listeners = new Set();
  const records = new Map();
  let seconds = 8;
  let current = null;
  let count = 0;
  const set = (part) => {
    state = { ...state, ...part };
    for (const fn of listeners) fn();
  };
  const data = (length) => new Float32Array(Math.round(length * rate)).fill(0.25);
  const played = [];
  return {
    get state() {
      return state;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set,
    records,
    played,
    rate,
    take: (length) => (seconds = length),
    /** A recording the page was closed on. */
    interrupted(id, project, meta, length) {
      records.set(id, { id, project, rate, meta, done: false, data: data(length) });
    },
    open: async () => set({ mic: 'ready' }),
    close() {},
    async start({ project, meta }) {
      count += 1;
      current = `take-${count}`;
      records.set(current, { id: current, project, rate, meta, done: false });
      set({ recording: true, wave: [] });
      return current;
    },
    async stop() {
      if (!current) return null;
      const id = current;
      current = null;
      records.get(id).data = data(seconds);
      set({ recording: false });
      return {
        id,
        rate,
        seconds,
        shift: (state.timing.ms ?? 0) / 1000,
        gaps: 0,
        data: records.get(id).data,
      };
    },
    async buffer(id) {
      if (!state.buffers.has(id)) {
        state.buffers.set(id, records.get(id)?.data ? { duration: 1 } : null);
        set({ buffers: state.buffers });
      }
      return state.buffers.get(id);
    },
    play: (list) => played.push(list),
    stopPlaying() {},
    check: async () => set({ timing: { phase: 'measured', ms: 18 } }),
    cancelCheck() {},
    setShift: (ms) => set({ timing: { phase: 'measured', ms } }),
    setHear: (hear) => set({ hear }),
    setOutput: async () => {},
    tuner: () => 81.5,
    hearDelay: () => 21,
    recordings: async (project) => [...records.values()].filter((r) => r.project === project),
    samples: async (id) => records.get(id)?.data ?? null,
    finish: async (id) => (records.get(id).done = true),
    forget: async (id) => records.delete(id),
    idle: async (id) => id !== current, // as the browser recorder's lock
  };
}

/** The six sound calls, silent, keeping what the transport was told. */
export function fakeSound() {
  const listeners = new Set();
  const told = [];
  return {
    told,
    context: {},
    apply() {},
    press() {},
    release() {},
    sample() {},
    transport: (change) => told.push(change),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    say(message) {
      for (const fn of listeners) fn({ type: 'state', counting: 0, ...message });
    },
  };
}
