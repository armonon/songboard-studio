/* global console -- a command-line tool */
/* eslint-disable no-console */
// The shell's pictures: first run, the project menu, and Make inside the shared frame.
//   node src/studio-next/shell/tools/compare.mjs <folder>
import process from 'node:process';
import { compare } from '../../make/tools/compare.mjs';

const out = process.argv[2];
if (!out) throw new Error('name a folder for the pictures');
console.log(
  (
    await compare(out, { bench: 'shell', names: ['first-run', 'menu_project', 'bring-in_files'] })
  ).join('\n')
);
console.log((await compare(out)).join('\n'));
