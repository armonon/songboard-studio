// Record's menus, as the pictures draw them. An item with no handler is shown off.
import { W, fill } from '../shell/words.js';
import { SOUNDS } from '../voice/sounds.js';

const item = (text, onPick, more) => ({ text, onPick, off: !onPick, ...more });

export const soundMenu = (chosen, pick, on = {}, sounds = SOUNDS) => ({
  label: W.soundMenu,
  items: [
    ...sounds.map((s) =>
      item(s.name, pick && (() => pick(s.id)), {
        hint: s.hint,
        paid: s.paid,
        chosen: s.id === chosen,
      })
    ),
    W.soundMenuMore,
    item(W.seeInMix, on.mix, { plain: true }),
    item(W.saveSound, on.save, { plain: true }),
  ],
});

export const countInMenu = ({ bars, always }, on) => ({
  label: W.countInSetting,
  items: [
    item(W.off, () => on.bars(0), { chosen: bars === 0 }),
    item(W.oneBar, () => on.bars(1), { chosen: bars === 1 }),
    item(fill(W.bars, 2), () => on.bars(2), { chosen: bars === 2 }),
    W.countInWhen,
    item(W.countInRecording, () => on.always(false), {
      hint: W.countInRecordingHint,
      chosen: !always,
    }),
    item(W.countInAlways, () => on.always(true), { chosen: always }),
  ],
});

export const trackKindMenu = (on) => ({
  label: W.addTrackSpoken,
  items: [
    W.kindHead,
    item(W.voice, on.voice, { hint: W.kindVoiceHint, stem: 'vox', plain: true }),
    item(W.guitar, on.guitar, { hint: W.kindGuitarHint, stem: 'gtr', plain: true }),
    item(W.bass, on.bass, { hint: W.kindBassHint, stem: 'bas', plain: true }),
    item(W.keys, on.keys, { hint: W.kindKeysHint, stem: 'key', plain: true }),
    item(W.beat, on.beat, { hint: W.kindBeatHint, stem: 'drm', plain: true }),
    item(W.kindOther, on.other, { hint: W.kindOtherHint, stem: 'oth', plain: true }),
  ],
});

export const trackMenu = (name, on) => ({
  label: fill(W.trackMenu, name),
  items: [
    item(W.renameTrack, on.rename, { plain: true }),
    item(W.changeKind, on.changeKind, { hint: W.changeKindHint, plain: true }),
    item(W.duplicateTrack, on.duplicate, { plain: true }),
    item(W.deleteTrack, on.remove, { hint: W.deleteTrackHint, plain: true }),
  ],
});

export const deviceMenu = (label, devices, chosen, onPick) => ({
  label,
  items: devices.map((d) =>
    item(d.label || label, () => onPick(d.id), { data: true, chosen: d.id === chosen })
  ),
});
