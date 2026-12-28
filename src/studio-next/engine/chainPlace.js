// A track's effects in the engine, changed without rebuilding the ones that stay: an effect
// that is still the same one gets only the controls that moved (the rack glides them), and one
// that was swapped, added or taken out is crossed over by the engine. Rebuilding all of them
// for every change clicked and dropped every tail.
import { BYPASS, CMD, FX, command } from './engineProtocol.js';

const FREE_AFTER = 250; // ms; the engine has crossfaded away from an effect long before this

const paramsOf = (rack) => Object.entries(rack.params).map(([id, value]) => [Number(id), value]);

/**
 * `handles`: the rack handles this may use, as an array it takes from and gives back to (one
 * array can be shared by several chains). `made(handle, rack)`: after an effect is created.
 * `set(racks, { track, params })` returns the commands to post; `params` adjusts a rack's list.
 */
export function createChainPlace({ host, handles, made, freeAfter = FREE_AFTER }) {
  let slots = []; // { handle, key, type, params: Map, bypass } or null

  const retire = (gone) => {
    if (!gone.length) return;
    setTimeout(() => {
      for (const handle of gone) host.post({ type: 'rackFree', handle });
      handles.push(...gone);
    }, freeAfter);
  };

  return {
    /** The handles of the effects in place. */
    get handlesInPlace() {
      return slots.filter(Boolean).map((slot) => slot.handle);
    },
    set(racks, { track, params = paramsOf }) {
      const commands = [];
      const gone = [];
      const next = [];
      for (let slot = 0; slot < Math.max(racks.length, slots.length); slot += 1) {
        const rack = racks[slot];
        const was = slots[slot];
        const list = rack ? params(rack) : [];
        const stays =
          rack &&
          was &&
          was.key === rack.key &&
          was.type === rack.type &&
          was.params.size === list.length &&
          list.every(([id]) => was.params.has(id));
        if (stays) {
          for (const [id, value] of list)
            if (was.params.get(id) !== value)
              commands.push(command(0, CMD.insertParam, track, slot, id, value));
          if (was.bypass !== !!rack.bypass)
            commands.push(command(0, CMD.insertParam, track, slot, BYPASS, rack.bypass ? 1 : 0));
          next[slot] = { ...was, params: new Map(list), bypass: !!rack.bypass };
          continue;
        }
        if (was) gone.push(was.handle);
        const handle = rack ? handles.pop() : undefined;
        if (handle === undefined) {
          if (was) commands.push(command(0, CMD.insertSet, track, slot, FX.none));
          next[slot] = null;
          continue;
        }
        host.post({
          type: 'rackCreate',
          handle,
          rackType: rack.type,
          params: list,
          bypass: !!rack.bypass,
        });
        made?.(handle, rack);
        commands.push(
          command(0, CMD.insertSet, track, slot, FX.rack, handle),
          command(0, CMD.insertParam, track, slot, BYPASS, rack.bypass ? 1 : 0)
        );
        next[slot] = {
          handle,
          key: rack.key,
          type: rack.type,
          params: new Map(list),
          bypass: !!rack.bypass,
        };
      }
      slots = next;
      retire(gone);
      return commands;
    },
  };
}
