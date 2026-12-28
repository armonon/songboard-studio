// Which engine the studio's arrangement plays through. The old one is the default.
//   ?engine=next in the address, or the saved setting, asks for the WebAssembly engine;
//   ?engine=classic asks for the old one for this visit, whatever is saved.
// VITE_STUDIO_ENGINE=next at build time asks for it too (the release gate with the flag on).
export const ENGINE_SETTING = 'songboard.engine';

export function nextEngineRequested() {
  try {
    const asked = new URLSearchParams(globalThis.location?.search || '').get('engine');
    if (asked) return asked === 'next';
    const saved = globalThis.localStorage?.getItem(ENGINE_SETTING);
    if (saved) return saved === 'next';
  } catch {
    /* No address or no storage: fall through to the build's default. */
  }
  return import.meta.env?.VITE_STUDIO_ENGINE === 'next';
}

/** The setting. A settings screen calls this; `null` goes back to the default. */
export function setEngineSetting(value) {
  if (value) globalThis.localStorage?.setItem(ENGINE_SETTING, value);
  else globalThis.localStorage?.removeItem(ENGINE_SETTING);
}
