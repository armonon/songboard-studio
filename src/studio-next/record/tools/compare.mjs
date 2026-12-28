/* global console -- a command-line tool */
/* eslint-disable no-console */
// Record's and the Timing check's pictures against the approved ones.
//   node src/studio-next/record/tools/compare.mjs <folder> [name ...]
import process from 'node:process';
import { compare } from '../../make/tools/compare.mjs';

const [out, ...only] = process.argv.slice(2);
if (!out) throw new Error('name a folder for the pictures');
const states = (prefix, list) => list.split(' ').map((name) => prefix + name);
const names = [
  ...states(
    'record_',
    'empty asking blocked no-input over-a-beat counting-in recording too-loud after-take takes ' +
      'many-takes guitar late bluetooth dropouts storage offline missing-file loading newer-version'
  ),
  'timing-check',
  ...states('timing-check_', 'headphones listening quick late bluetooth'),
  ...states('menu_', 'sound count-in track-kind track'),
];
console.log(
  (await compare(out, { bench: 'record', names: only.length ? only : names })).join('\n')
);
