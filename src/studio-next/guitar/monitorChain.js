// Puts a guitar chain on one track of a running engine, so "Hear myself" plays through it, and
// keeps it in step as the chain is edited. The engine joins the input to the track ahead of
// its effects and records the input itself, so the take stays dry.
//
//   const monitor = createMonitorChain({ post: host.post, send: host.send, track: 0 });
//   monitor.set(chainRacks(chain));   // again after every edit; only what changed is sent
//   monitor.clear();
//
// `post` and `send` are the engine host's (../engine/engineHost.js). This owns the rack
// handles it is given (`handles`), so the engine it talks to must not hand them to anyone else.
import { BYPASS, CMD, FX, LIMITS, command } from '../engine/engineProtocol.js';

export function createMonitorChain({
  post,
  send,
  track = 0,
  handles = Array.from({ length: 2 * LIMITS.slots }, (_, i) => i),
}) {
  const free = [...handles].reverse();
  let slots = []; // per slot: { key, type, handle, params, bypass }
  let retired = []; // handles to free at the next change, once the engine has let go of them

  const sendAll = (commands) => {
    if (commands.length) send(commands);
  };

  return {
    /** `racks`: what chainRacks gives. Throws when the chain does not fit the track. */
    set(racks) {
      if (racks.length > LIMITS.slots)
        throw new Error(`A track holds ${LIMITS.slots} effects; this chain has ${racks.length}.`);
      for (const handle of retired) {
        post({ type: 'rackFree', handle });
        free.push(handle);
      }
      retired = [];
      const commands = [];
      const next = [];
      const count = Math.max(racks.length, slots.length);
      for (let i = 0; i < count; i += 1) {
        const rack = racks[i];
        const was = slots[i];
        if (!rack) {
          retired.push(was.handle);
          commands.push(command(0, CMD.insertSet, track, i, FX.none));
          continue;
        }
        const params = Object.entries(rack.params).map(([id, value]) => [Number(id), value]);
        const bypass = !!rack.bypass;
        if (was && was.key === rack.key && was.type === rack.type) {
          for (const [id, value] of params)
            if (was.params.find(([each]) => each === id)?.[1] !== value)
              commands.push(command(0, CMD.insertParam, track, i, id, value));
          if (was.bypass !== bypass)
            commands.push(command(0, CMD.insertParam, track, i, BYPASS, bypass ? 1 : 0));
          next.push({ ...was, params, bypass });
          continue;
        }
        if (was) retired.push(was.handle);
        const handle = free.pop();
        if (handle === undefined) throw new Error('No effect of the rack is left for this chain.');
        post({ type: 'rackCreate', handle, rackType: rack.type, params, bypass });
        commands.push(command(0, CMD.insertSet, track, i, FX.rack, handle));
        next.push({ key: rack.key, type: rack.type, handle, params, bypass });
      }
      slots = next;
      sendAll(commands);
    },
    clear() {
      this.set([]);
    },
    /** What is on the track now: [{ key, type, handle, bypass }]. */
    get slots() {
      return slots.map(({ key, type, handle, bypass }) => ({ key, type, handle, bypass }));
    },
  };
}
