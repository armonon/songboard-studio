// Undo and redo over whole values. One history holds the whole project, so a change made on
// one screen can be taken back from another.

export const startHistory = (value) => ({ past: [], now: value, future: [], tag: null });

/** `tag`: changes with the same tag (one drag of one fader) undo as one. */
export function change(history, next, tag = null) {
  if (next === history.now) return history;
  const same = tag !== null && tag === history.tag;
  return {
    past: same ? history.past : [...history.past, history.now].slice(-100),
    now: next,
    future: [],
    tag,
  };
}
export const undo = (h) =>
  h.past.length
    ? { past: h.past.slice(0, -1), now: h.past.at(-1), future: [h.now, ...h.future], tag: null }
    : h;
export const redo = (h) =>
  h.future.length
    ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1), tag: null }
    : h;
