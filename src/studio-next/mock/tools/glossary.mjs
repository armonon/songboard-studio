/* global console -- a command-line tool */
/* eslint-disable no-console */
// Rewrites the "Every string" table of docs/web-daw/design/GLOSSARY.md from
// words.js, so the document and the code cannot drift. words.test.jsx fails if
// they differ. Run: node src/studio-next/mock/tools/glossary.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { W } from '../words.js';

const file = path.resolve('docs/web-daw/design/GLOSSARY.md');
const head = '## Every string';
const text = readFileSync(file, 'utf8');
const at = text.indexOf(head);
if (at < 0) throw new Error(`${file} has no "${head}" section`);
const rows = Object.entries(W).map(
  ([name, phrase]) => `| \`${name}\` | ${phrase.replace(/\|/g, '\\|')} |`
);
const table = [
  head,
  '',
  `Written by \`src/studio-next/mock/tools/glossary.mjs\` from \`src/studio-next/mock/words.js\`: ${rows.length} phrases. \`{}\` is filled in by the screen. Do not edit this table by hand.`,
  '',
  '| Name in code | On screen |',
  '| --- | --- |',
  ...rows,
  '',
].join('\n');
writeFileSync(file, text.slice(0, at) + table);
console.log(`${rows.length} phrases written`);
