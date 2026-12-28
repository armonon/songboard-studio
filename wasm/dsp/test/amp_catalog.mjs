// Writes src/studio-next/guitar/ampCatalog.json from the WebAssembly build of the amp and
// cabinet, so the interface can read names, ranges and presets without loading a module. The
// C++ tables are the source.
//   source ~/emsdk/emsdk_env.sh && wasm/dsp/test/amp_build_wasm.sh
//   node wasm/dsp/test/amp_catalog.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(join(here, '..', 'build', 'amp', 'sattari-amp.wasm'))
);
const imports = {};
for (const { module: from, name } of WebAssembly.Module.imports(module)) {
  imports[from] ??= {};
  imports[from][name] = () => 0;
}
const x = new WebAssembly.Instance(module, imports).exports;
x._initialize?.();
const start = x.sat_amp_catalog_json();
const bytes = new Uint8Array(x.memory.buffer);
let end = start;
while (bytes[end]) end += 1;
const catalog = JSON.parse(new TextDecoder().decode(bytes.slice(start, end)));
// Latency in samples is the same at every sample rate for both; it is written here so the
// interface can state it without the module.
const instance = (type) => {
  const h = x.sat_amp_create(type);
  x.sat_amp_prepare(h, 48000, 128);
  const latency = x.sat_amp_latency(h);
  x.sat_amp_destroy(h);
  return latency;
};
catalog[0].latency = instance(1);
catalog[1].latency = instance(2);
const out = join(here, '..', '..', '..', 'src', 'studio-next', 'guitar', 'ampCatalog.json');
writeFileSync(out, JSON.stringify(catalog, null, 1) + '\n');
console.log(`Wrote ${out}`);
