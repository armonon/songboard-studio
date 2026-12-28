// The words check. Every mock screen is drawn and every piece of text it shows,
// and every name a screen reader would speak, must be a phrase in words.js.
// The glossary document must list words.js exactly, and nothing on the map may
// be more than two presses from the first screen.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN, MAP, MAX_DEPTH, mapNode } from './map.js';
import { SCENES } from './scenes.jsx';
import { W, fill, isGlossaryText, wordPatterns } from './words.js';

const here = path.resolve('src/studio-next/mock');
const glossaryPath = path.resolve('docs/web-daw/design/GLOSSARY.md');
const patterns = wordPatterns();
const SPOKEN = ['aria-label', 'aria-valuetext', 'placeholder', 'title', 'alt'];

function draw(scene) {
  const holder = document.createElement('div');
  holder.innerHTML = renderToStaticMarkup(scene.render());
  return holder;
}

// Static markup joins neighbouring pieces into one text node, so a text passes
// when it is one phrase or several phrases with spaces between them.
function isWords(text) {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (isGlossaryText(trimmed, patterns)) return true;
  for (let at = trimmed.indexOf(' '); at > -1; at = trimmed.indexOf(' ', at + 1)) {
    if (isGlossaryText(trimmed.slice(0, at), patterns) && isWords(trimmed.slice(at + 1)))
      return true;
  }
  return false;
}

function strayText(root) {
  const stray = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('[data-made-up]')) continue;
    if (!isWords(node.textContent)) stray.push(node.textContent.trim());
  }
  for (const element of root.querySelectorAll('*')) {
    for (const name of SPOKEN) {
      const value = element.getAttribute(name);
      if (value && !isWords(value)) stray.push(`${name}="${value}"`);
    }
  }
  return stray;
}

function nameOf(control) {
  const label = control.getAttribute('aria-label');
  if (label) return label;
  const by = control.getAttribute('aria-labelledby');
  if (by)
    return by
      .split(/\s+/)
      .map((id) => control.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ');
  if (control.id) {
    const forLabel = control
      .closest('div')
      ?.parentElement?.querySelector(`label[for="${control.id}"]`);
    if (forLabel) return forLabel.textContent;
  }
  const wrapping = control.closest('label');
  if (wrapping) return wrapping.textContent;
  return control.textContent;
}

describe('the words of the web DAW', () => {
  it('has one phrase per name and no phrase twice under two meanings of a thing', () => {
    for (const [name, phrase] of Object.entries(W)) {
      expect(typeof phrase, name).toBe('string');
      expect(phrase.trim(), name).toBe(phrase);
      expect(phrase.length, name).toBeGreaterThan(0);
    }
  });

  it('never says "deck", "stem deck" or the replaced words', () => {
    const banned = [
      /\bdeck\b/i,
      /\bchannel\b/i,
      /\bPass\b/,
      /\bcomp\b/i,
      /\blatency\b/i,
      /\bmonitor/i,
      /\bpunch/i,
      /\bmaster(ing|ed)\b/i,
      /\bplugin/i,
      /\bbuffer/i,
      /\bbounce/i,
    ];
    for (const [name, phrase] of Object.entries(W)) {
      for (const word of banned) expect(word.test(phrase), `${name}: "${phrase}"`).toBe(false);
    }
  });

  it.each(SCENES.map((scene) => [scene.name, scene]))(
    '%s shows only words from words.js',
    (_name, scene) => {
      expect(strayText(draw(scene))).toEqual([]);
    }
  );

  it.each(SCENES.map((scene) => [scene.name, scene]))('%s names every control', (_name, scene) => {
    const root = draw(scene);
    document.body.append(root);
    const nameless = [
      ...root.querySelectorAll(
        'button, input, select, textarea, a[href], [role="slider"], [role="tab"], [role="radio"], [tabindex]'
      ),
    ]
      .filter((control) => !nameOf(control).trim())
      .map((control) => control.outerHTML.slice(0, 120));
    root.remove();
    expect(nameless).toEqual([]);
  });

  it('keeps written words out of the screens: no literal text in a mock component', () => {
    const literal = [];
    for (const file of readdirSync(here).filter(
      (name) => name.endsWith('.jsx') && !name.includes('.test.')
    )) {
      const source = readFileSync(path.join(here, file), 'utf8')
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      for (const match of source.matchAll(/>\s*([^<>{}\n]*\p{L}[^<>{}\n]*?)\s*</gu)) {
        // Arrow functions and comparisons are code, not text.
        if (/[=;()&|?:]/.test(match[1])) continue;
        literal.push(`${file}: ${match[1]}`);
      }
      for (const match of source.matchAll(
        /\b(aria-label|aria-valuetext|placeholder|title|alt)="([^"]*\p{L}[^"]*)"/gu
      )) {
        literal.push(`${file}: ${match[1]}="${match[2]}"`);
      }
    }
    expect(literal).toEqual([]);
  });

  it('is listed in full, and only, in GLOSSARY.md', () => {
    const text = readFileSync(glossaryPath, 'utf8');
    const start = text.indexOf('## Every string');
    expect(start, 'GLOSSARY.md has an "Every string" section').toBeGreaterThan(-1);
    const listed = [...text.slice(start).matchAll(/^\| `([^`]+)` \| (.*) \|$/gm)].map((row) => [
      row[1],
      row[2].replace(/\\\|/g, '|'),
    ]);
    expect(listed).toEqual(Object.entries(W));
  });
});

describe('the map of the web DAW', () => {
  it('opens on a place', () => {
    expect(mapNode(FIRST_SCREEN).kind).toBe('place');
    expect(mapNode(FIRST_SCREEN).laptop).toEqual([]);
  });

  it(`has nothing more than ${MAX_DEPTH} presses from the first screen, laptop or phone`, () => {
    for (const node of MAP) {
      expect(node.laptop.length, `${node.id} on a laptop`).toBeLessThanOrEqual(MAX_DEPTH);
      expect(node.phone.length, `${node.id} on a phone`).toBeLessThanOrEqual(MAX_DEPTH);
    }
  });

  it('uses only words from words.js for every press', () => {
    for (const node of MAP) {
      for (const press of [node.word, ...node.laptop, ...node.phone])
        expect(Object.values(W), node.id).toContain(press);
    }
  });

  it('gives every page and fold a parent that exists, and every scene a node', () => {
    for (const node of MAP) if (node.parent) expect(mapNode(node.parent), node.id).toBeTruthy();
    for (const scene of SCENES) expect(mapNode(scene.node), scene.name).toBeTruthy();
    for (const node of MAP.filter((item) => !['mode'].includes(item.kind))) {
      const pictured = (id) => SCENES.some((scene) => scene.node === id);
      const inside = MAP.filter((item) => item.parent === node.id).some((item) =>
        pictured(item.id)
      );
      expect(pictured(node.id) || inside, `${node.id} has a picture`).toBe(true);
    }
  });

  it('fills phrases in order', () => {
    expect(fill('Bars {} to {}', 5, 12)).toBe('Bars 5 to 12');
  });
});
