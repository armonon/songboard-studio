// The words check for the live mixing pictures: every text shown and every name
// spoken is a phrase of words.js or of liveWords.js (the proposed words), no
// control is nameless, and no proposed word is one the glossary forbids.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LIVE_SCENES } from './live-scenes.jsx';
import { ALL, LW } from './liveWords.js';
import { W } from './words.js';

const patterns = Object.values(ALL).map((phrase) => {
  const body = phrase
    .split('{}')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.+?');
  return new RegExp(`^${body}$`);
});
const isPhrase = (text) => !/\p{L}/u.test(text) || patterns.some((pattern) => pattern.test(text));
function isWords(text) {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed || isPhrase(trimmed)) return true;
  for (let at = trimmed.indexOf(' '); at > -1; at = trimmed.indexOf(' ', at + 1))
    if (isPhrase(trimmed.slice(0, at)) && isWords(trimmed.slice(at + 1))) return true;
  return false;
}
function draw(scene) {
  const holder = document.createElement('div');
  holder.innerHTML = renderToStaticMarkup(scene.render());
  return holder;
}

describe('the words of live mixing', () => {
  it('proposes no word the glossary forbids, and none that words.js already has', () => {
    const banned = [/\bdeck\b/i, /\bchannel\b/i, /\bcrossfad/i, /\bsync\b/i, /\bmute\b/i, /\bDJ\b/];
    for (const [name, phrase] of Object.entries(LW)) {
      for (const word of banned) expect(word.test(phrase), `${name}: "${phrase}"`).toBe(false);
      expect(Object.values(W), name).not.toContain(phrase);
      expect(name in W, name).toBe(false);
    }
  });

  it.each(LIVE_SCENES.map((scene) => [scene.name, scene]))(
    '%s shows only known words and names every control',
    (_name, scene) => {
      const root = draw(scene);
      const stray = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest('[data-made-up]')) continue;
        if (!isWords(node.textContent)) stray.push(node.textContent.trim());
      }
      for (const element of root.querySelectorAll('[aria-label], [aria-valuetext]'))
        for (const name of ['aria-label', 'aria-valuetext']) {
          const value = element.getAttribute(name);
          if (value && !isWords(value)) stray.push(`${name}="${value}"`);
        }
      expect(stray).toEqual([]);
      const nameless = [...root.querySelectorAll('button, [role="slider"]')].filter(
        (control) => !(control.getAttribute('aria-label') || control.textContent).trim()
      );
      expect(nameless.map((control) => control.outerHTML.slice(0, 100))).toEqual([]);
    }
  );
});
