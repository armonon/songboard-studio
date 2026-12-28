// The bench by itself, so it can be measured as a production build:
//   npx vite build -c src/studio-next/timeline/bench/vite.config.js
//   npx vite preview -c src/studio-next/timeline/bench/vite.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const out = path.join(root, '.local-data/timeline-bench');

export default defineConfig({
  root: here,
  publicDir: false,
  plugins: [
    react(),
    {
      name: 'bench-fonts',
      apply: 'build',
      closeBundle: () =>
        fs.cpSync(path.join(root, 'public/fonts'), path.join(out, 'fonts'), { recursive: true }),
    },
  ],
  worker: { format: 'es' },
  build: { outDir: out, emptyOutDir: true },
  preview: { host: '127.0.0.1', port: 4411, strictPort: true },
});
