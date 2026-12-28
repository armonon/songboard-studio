// The effect rack's WebAssembly module (wasm/dsp/src/fx_*) outside the audio thread: loading it,
// reading its catalogue and turning preset text into parameter values.

/** `module`: a compiled WebAssembly.Module. Returns the exports. */
export function instantiateFx(module) {
  const imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {};
    imports[from][name] = () => 0;
  }
  const x = new WebAssembly.Instance(module, imports).exports;
  x._initialize?.();
  return x;
}

export function readCatalog(x) {
  const start = x.sat_rack_catalog_json();
  const bytes = new Uint8Array(x.memory.buffer);
  let end = start;
  while (bytes[end]) end += 1;
  return JSON.parse(new TextDecoder().decode(bytes.slice(start, end)));
}

/** Every parameter of `info` (one catalogue entry) as a preset leaves it, in table order. */
export function presetValues(info, presetName) {
  const values = info.params.map((p) => p.def);
  if (presetName === undefined) return values;
  const preset = info.presets.find((p) => p.name === presetName);
  if (!preset) throw new Error(`${info.name} has no preset called ${presetName}.`);
  for (const one of preset.values.split(',').filter(Boolean)) {
    const [id, value] = one.split('=');
    const index = info.params.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`${info.name} has no control called ${id}.`);
    values[index] = Number(value);
  }
  return values;
}
