// Writes src/studio-next/fx/catalog.json from the WebAssembly module, so the interface can read
// names, units, ranges and presets without loading the module. The C++ tables are the source;
// src/studio-next/fx/fx.test.js fails when the two differ.
//   node wasm/dsp/test/fx_catalog.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instantiateFx, readCatalog } from '../../../src/studio-next/fx/fxModule.js';

const dir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'src',
  'studio-next',
  'fx'
);
const x = instantiateFx(new WebAssembly.Module(readFileSync(join(dir, 'sattari-fx.wasm'))));
writeFileSync(join(dir, 'catalog.json'), JSON.stringify(readCatalog(x), null, 1) + '\n');
// The amp model (effect 22) is only in the larger module; its entry is kept with the guitar.
const models = instantiateFx(
  new WebAssembly.Module(readFileSync(join(dir, 'sattari-fx-models.wasm')))
);
const extra = readCatalog(models).filter((t) => !readCatalog(x).some((u) => u.type === t.type));
writeFileSync(
  join(dir, '..', 'guitar', 'modelCatalog.json'),
  JSON.stringify(extra, null, 1) + '\n'
);
