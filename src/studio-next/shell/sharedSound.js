// The engine's sound, with the plain one behind it for what the engine cannot play: it holds
// one bank of pads, and a project with a beat and a chopped beat needs two. The same six
// calls as make/sound.js; `rig` is there only while the engine is the one playing.
import { sections } from '../make/commands.js';

/** Turned off by `localStorage['songboard.sound'] = 'web'`, for tests and for trouble. */
export function engineCanRun(context, scope = globalThis) {
  if (!scope.crossOriginIsolated || !context.audioWorklet) return false;
  try {
    return scope.localStorage?.getItem('songboard.sound') !== 'web';
  } catch {
    return true;
  }
}

export const needsTwoPadBanks = (project) => {
  const names = Object.keys(sections(project));
  return names.some((n) => n.startsWith('beat/')) && names.some((n) => n.startsWith('chop/'));
};

export async function createSharedSound(context, engine, makeWeb) {
  const listeners = new Set();
  let current = engine;
  let web = null;
  let making = null;
  let held = null; // the last project applied
  let chopped = null; // the last sample given
  const forward = (from) =>
    from.subscribe((message) => {
      if (from === current) for (const fn of listeners) fn(message);
    });
  forward(engine);

  const mark = () => {
    const root = globalThis.document?.documentElement;
    if (root) root.dataset.sound = current === engine ? 'engine' : 'web';
  };
  mark();
  const switchTo = (next) => {
    if (next === current) return;
    current.transport({ playing: false });
    current = next;
    mark();
    if (chopped) current.sample(...chopped);
    if (held) current.apply(held);
  };

  return {
    context,
    get library() {
      return current.library;
    },
    get latency() {
      return current.latency;
    },
    get rig() {
      return current === engine ? engine.rig : null;
    },
    outputDelay: () => current.outputDelay(),
    apply(project) {
      held = project;
      if (!needsTwoPadBanks(project)) {
        if (current !== engine) switchTo(engine);
        else engine.apply(project);
        return;
      }
      if (web) {
        if (current !== web) switchTo(web);
        else web.apply(project);
        return;
      }
      making ||= makeWeb().then((made) => {
        web = made;
        forward(web);
        if (needsTwoPadBanks(held)) switchTo(web);
      });
    },
    press: (...args) => current.press(...args),
    release: (...args) => current.release(...args),
    transport: (change) => current.transport(change),
    // The plain sound has no levels of its own.
    levels: (levels) => engine.levels?.(levels),
    sample(...args) {
      chopped = args;
      current.sample(...args);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
