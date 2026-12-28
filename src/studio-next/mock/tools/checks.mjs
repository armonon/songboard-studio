/* global document, getComputedStyle, innerWidth, innerHeight, NodeFilter -- these functions run inside the page */
// The design checks, run inside the page on one scene at one size.
// inspectPage is passed to page.evaluate, so it must stand alone: no imports,
// nothing from this file's scope.

export function inspectPage({ phone, patternSources, said }) {
  const patterns = patternSources.map((source) => new RegExp(source));
  const failures = [];
  const counts = { controls: 0, texts: 0 };
  const fail = (check, what) => failures.push({ check, what });

  const shown = (element) => {
    if (element.closest('[inert]')) return false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const describe = (element) => {
    const label = element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40);
    return `${element.tagName.toLowerCase()}.${String(element.className).split(' ').slice(0, 2).join('.')} "${label}"`;
  };
  // The part of a box that is not cut off by a clipping parent or the window,
  // and whether everything that cuts it is a place that scrolls.
  const visiblePart = (box, element) => {
    const part = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    let cutByScroll = false;
    let cutHard = false;
    const cut = (limit, scrollsX, scrollsY) => {
      const mark = (scrolls) => {
        if (scrolls) cutByScroll = true;
        else cutHard = true;
      };
      if (part.left < limit.left - 1 || part.right > limit.right + 1) mark(scrollsX);
      if (part.top < limit.top - 1 || part.bottom > limit.bottom + 1) mark(scrollsY);
      part.left = Math.max(part.left, limit.left);
      part.top = Math.max(part.top, limit.top);
      part.right = Math.min(part.right, limit.right);
      part.bottom = Math.min(part.bottom, limit.bottom);
    };
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const x = style.overflowX;
      const y = style.overflowY;
      if (x === 'visible' && y === 'visible') continue;
      cut(node.getBoundingClientRect(), /auto|scroll/.test(x), /auto|scroll/.test(y));
    }
    cut({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }, false, false);
    part.width = Math.max(0, part.right - part.left);
    part.height = Math.max(0, part.bottom - part.top);
    return { part, cutByScroll, cutHard };
  };
  const cross = (a, b, slack) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > slack &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > slack;

  const luminance = ([r, g, b]) => {
    const part = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  const parse = (colour) => {
    const numbers = colour.match(/[\d.]+/g).map(Number);
    return { rgb: numbers.slice(0, 3), alpha: numbers.length > 3 ? numbers[3] : 1 };
  };
  const ratio = (one, two) => {
    const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  };
  const groundOf = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const { rgb, alpha } = parse(getComputedStyle(node).backgroundColor);
      if (alpha >= 0.99) return rgb;
      if (alpha > 0) return null;
    }
    return [255, 255, 255];
  };

  // Whether something lies under a fixed band of the screen (the header, a
  // notice, the bar, the tab strip) that it does not belong to: content that ran
  // out of its place and was painted over.
  const BANDS = '.sb-header, .sb-notice, .sb-bar, .sb-tabstrip';
  const under = (element, box) => {
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    if (!top || top.closest('[inert]')) return false;
    return top.closest(BANDS) !== element.closest(BANDS);
  };

  // 0. A place that scrolls and has more must show its mark, so nothing is cut
  // off with no sign that there is more.
  for (const place of document.querySelectorAll('.sb *')) {
    if (!shown(place)) continue;
    const style = getComputedStyle(place);
    const down = /auto|scroll/.test(style.overflowY) && place.scrollHeight - place.clientHeight > 4;
    const across = /auto|scroll/.test(style.overflowX) && place.scrollWidth - place.clientWidth > 4;
    if (!down && !across) continue;
    const mark = [...place.children].find((child) => child.classList.contains('sb-moresign'));
    if (!mark || getComputedStyle(mark).display === 'none') {
      fail('more', `scrolls with no sign of more: ${describe(place)}`);
      continue;
    }
    // The mark is a band of the place's own ground along its edge. A mark that
    // floats see-through over what scrolls would sit on a control or a number.
    const band = mark.getBoundingClientRect();
    const colour = getComputedStyle(mark)
      .backgroundColor.match(/[\d.]+/g)
      .map(Number);
    const solid = colour.length < 4 || colour[3] >= 0.99;
    if (!solid || (down ? band.height : band.width) < 16)
      fail('more', `the mark floats over what scrolls: ${describe(place)}`);
    // On a phone a panel fits. Only a list (takes, notes, a menu, a library)
    // may scroll: it is marked data-scroll="list".
    // Sideways, a page (Finish, Settings, Timing check) is a plain page that scrolls.
    const page = innerHeight < 500 && place.hasAttribute('data-page');
    if (phone && !page && place.getAttribute('data-scroll') !== 'list')
      fail(
        'fits',
        `does not fit, ${down ? place.scrollHeight - place.clientHeight : place.scrollWidth - place.clientWidth} px over: ${describe(place)}`
      );
  }

  // 0b. The bar is true. "Playing" goes with a Pause button, never a play
  // triangle; "Ready" is not said while the screen says recording cannot work;
  // a screen that edits the song has Undo and Redo in sight.
  const bar = [...document.querySelectorAll('.sb-bar')].find(shown);
  if (bar) {
    const status = bar.querySelector('.sb-status strong');
    // What is read, not what is in the page: a status may hold a laptop's words
    // and a phone's, with one of them not shown.
    const word = status ? status.innerText.trim() : '';
    const play = [...bar.querySelectorAll('.sb-play')].find(shown);
    const isPlaying = said.playing.includes(word);
    if (play && isPlaying && play.getAttribute('aria-label') !== said.pause)
      fail('bar', `"${word}" beside a button named "${play.getAttribute('aria-label')}"`);
    if (play && !isPlaying && play.getAttribute('aria-label') !== said.play)
      fail('bar', `"${word}" beside a button named "${play.getAttribute('aria-label')}"`);
    if (word === said.ready) {
      if ([...document.querySelectorAll('[data-not-ready]')].some(shown))
        fail('bar', `"${word}" while the screen says recording will not work`);
      const record = [...bar.querySelectorAll('.sb-record')].find(shown);
      if (record && record.disabled) fail('bar', `"${word}" with Record unable to act`);
    }
    if ([...document.querySelectorAll('[data-edits]')].some(shown)) {
      for (const name of ['.sb-undo', '.sb-redo'])
        if (![...bar.querySelectorAll(name)].some(shown))
          fail('bar', `a screen that edits the song without ${name.slice(4)} in sight`);
    }
  }

  // 0e. Chosen is not the next step: a chosen take part, project or loop is
  // never an ink fill, which is what the screen's next step wears.
  // On a phone that holds for everything chosen: an open view, a chosen tab or
  // option is an outline with bold words; only the next step is an ink fill.
  for (const item of document.querySelectorAll(
    phone
      ? '.sb-part, .sb-listrow, .sb-btn.is-chosen, .sb-pick.is-chosen, [aria-selected="true"]'
      : '.sb-part, .sb-listrow'
  )) {
    if (!shown(item)) continue;
    const chosen =
      item.getAttribute('aria-pressed') === 'true' ||
      item.getAttribute('aria-selected') === 'true' ||
      /\bis-(chosen|picked)\b/.test(item.className);
    if (!chosen) continue;
    const { rgb, alpha } = parse(getComputedStyle(item).backgroundColor);
    if (alpha > 0.5 && luminance(rgb) < 0.05)
      fail('chosen', `filled with ink like a next step: ${describe(item)}`);
  }

  // 0c. A drag handle belongs to its block: its middle lies on the block (an
  // end or a corner counts), never out in the lane beside it.
  for (const handle of document.querySelectorAll('[data-handle]')) {
    if (!shown(handle) || !handle.parentElement) continue;
    const box = handle.getBoundingClientRect();
    const block = handle.parentElement.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    if (x < block.left - 2 || x > block.right + 2 || y < block.top - 2 || y > block.bottom + 2)
      fail('handles', `off its block: ${describe(handle)}`);
  }

  // 0e. On a phone: a menu or a sheet has Close in it; a slider shows a handle
  // where it is held; a bar with a transport says where the song is.
  const drawn = (item) => {
    if (!item || getComputedStyle(item).display === 'none') return false;
    const box = item.getBoundingClientRect();
    return box.width > 2 && box.height > 2;
  };
  if (phone) {
    for (const sheet of document.querySelectorAll('.sb-menu')) {
      if (!drawn(sheet)) continue;
      const close = sheet.querySelector('.sb-sheet-close');
      const box = close && close.getBoundingClientRect();
      const frame = sheet.getBoundingClientRect();
      if (!drawn(close) || box.bottom > frame.bottom + 1 || box.top < frame.top - 1)
        fail('close', `a sheet with no Close in sight: ${describe(sheet)}`);
    }
    for (const slider of document.querySelectorAll('.sb-fader')) {
      if (!shown(slider)) continue;
      if (!drawn(slider.querySelector('.sb-fader-handle')))
        fail('held', `a slider with no handle: ${describe(slider)}`);
    }
    for (const bar of document.querySelectorAll('.sb-bar')) {
      const where = bar.querySelector('.sb-position');
      if (drawn(bar) && where && !drawn(where))
        fail('where', 'the bar does not say where the song is');
    }
  }

  // 0f. Sideways, a list that scrolls reaches down to the bar: no control sits
  // under it, where a cut row would hide the way to it.
  if (phone && innerHeight < 500) {
    for (const place of document.querySelectorAll('.sb-frame *')) {
      if (!shown(place)) continue;
      const style = getComputedStyle(place);
      if (!/auto|scroll/.test(style.overflowY) || place.scrollHeight - place.clientHeight <= 4)
        continue;
      const frame = place.getBoundingClientRect();
      for (const control of document.querySelectorAll(
        '.sb-main button, .sb-main input, .sb-main [role="slider"]'
      )) {
        if (place.contains(control) || !shown(control)) continue;
        const box = control.getBoundingClientRect();
        if (box.top >= frame.bottom - 1 && box.left < frame.right && box.right > frame.left) {
          fail('under', `a control under a list that scrolls: ${describe(control)}`);
          break;
        }
      }
    }
  }

  // 0g. Labels do not collide: two pieces of text side by side in one place
  // never share space.
  for (const parent of document.querySelectorAll('.sb *')) {
    if (parent.children.length < 2 || parent.children.length > 24) continue;
    const labels = [...parent.children].filter(
      (item) =>
        !item.children.length &&
        item.textContent.trim() &&
        getComputedStyle(item).display !== 'none' &&
        getComputedStyle(item).visibility !== 'hidden' &&
        item.getClientRects().length
    );
    // One box per line of words: a sentence that wraps is not a rectangle.
    const lines = labels.map((item) => {
      const range = document.createRange();
      range.selectNodeContents(item);
      return [...range.getClientRects()].filter((line) => line.width > 0 && line.height > 0);
    });
    for (let a = 0; a < labels.length; a += 1)
      for (let b = a + 1; b < labels.length; b += 1) {
        const hit = lines[a].some((one) =>
          lines[b].some(
            (two) =>
              Math.min(one.right, two.right) - Math.max(one.left, two.left) > 3 &&
              Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 3
          )
        );
        if (hit)
          fail(
            'collide',
            `"${labels[a].textContent.trim()}" over "${labels[b].textContent.trim()}"`
          );
      }
  }

  // 0d. The whole beat on a small screen can be read: the 16 step numbers
  // over it, and each sound's row named and at least 12 px high.
  for (const map of document.querySelectorAll('.sb-beatmap')) {
    if (!phone || !shown(map)) continue;
    const numbers = [...map.querySelectorAll('.sb-mapruler span')].filter(
      (item) => shown(item) && /^\d+$/.test(item.textContent.trim())
    );
    if (numbers.length !== 16) fail('beat', `the whole beat shows ${numbers.length} step numbers`);
    for (const row of map.querySelectorAll('.sb-maprow')) {
      if (!shown(row)) continue;
      const name = row.querySelector('.sb-maprow-name');
      const height = row.getBoundingClientRect().height;
      if (!name || !shown(name) || !name.textContent.trim())
        fail('beat', 'a row of the whole beat has no name');
      else if (height < 11.5)
        fail('beat', `row "${name.textContent.trim()}" is ${Math.round(height)} px high`);
    }
  }

  // 1. Controls: name, size, overlap.
  const controls = [
    ...document.querySelectorAll(
      'button, a[href], input, select, textarea, [role="slider"], [role="switch"], [role="tab"], [role="radio"], [tabindex]'
    ),
  ].filter(shown);
  const placed = [];
  controls.forEach((element, index) => {
    element.dataset.check = String(index);
    counts.controls++;
    const name =
      element.getAttribute('aria-label') ||
      element.textContent.trim() ||
      element.getAttribute('placeholder') ||
      (element.labels && element.labels[0] && element.labels[0].textContent.trim());
    if (!name) fail('name', describe(element));
    const box = element.getBoundingClientRect();
    const { part, cutByScroll, cutHard } = visiblePart(box, element.parentElement);
    if (cutHard) fail('clipped', `control cut off: ${describe(element)}`);
    const whole = !cutByScroll && !cutHard;
    // A grid of steps or notes is dense by nature: with a mouse its cells may be 24 px.
    // On a phone nothing is let off.
    const least = phone ? 44 : element.hasAttribute('data-dense') ? 24 : 28;
    if (whole && (box.width < least - 0.5 || box.height < least - 0.5))
      fail(
        'target',
        `${Math.round(box.width)}x${Math.round(box.height)}, under ${least}: ${describe(element)}`
      );
    if (part.width > 0 && part.height > 0) placed.push({ element, part });
    if (whole && under(element, box)) fail('covered', describe(element));
  });
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      // A drag handle sits on the block it moves (and may reach its neighbour).
      // Two handles on top of each other are still a fault.
      const handles = [a, b].filter((item) => item.element.hasAttribute('data-handle')).length;
      if (
        handles === 1 &&
        a.element.closest('[data-handles]') === b.element.closest('[data-handles]')
      )
        continue;
      // In a grid that scrolls, notes pass under the column of names that stays put.
      const stuck = [a, b].filter((item) => item.element.closest('[data-stays]')).length;
      if (stuck === 1 && a.element.closest('[data-scroll]') === b.element.closest('[data-scroll]'))
        continue;
      if (cross(a.part, b.part, 1))
        fail('overlap', `${describe(a.element)} over ${describe(b.element)}`);
    }
  }

  // 2. Words: clipping, contrast, overlap, glossary.
  const isWord = (text) => {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (!trimmed || !/\p{L}/u.test(trimmed)) return true;
    return patterns.some((pattern) => pattern.test(trimmed));
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const words = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!node.textContent.trim() || !shown(element)) continue;
    counts.texts++;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const { part, cutByScroll, cutHard } = visiblePart(box, element);
    const text = node.textContent.trim().slice(0, 50);
    // One box per line: a sentence that wraps is not a rectangle.
    const lineBoxes = [...range.getClientRects()].filter(
      (line) => line.width > 0 && line.height > 0
    );
    if (cutHard) fail('clipped', `"${text}"`);
    if (!element.closest('[data-made-up]') && !isWord(node.textContent)) fail('words', `"${text}"`);
    if (part.width <= 0 || part.height <= 0) continue;
    if (!cutByScroll && !cutHard)
      for (const line of lineBoxes) words.push({ node, element, part: line, text });
    if (!cutByScroll && !cutHard && under(element, lineBoxes[0] || box))
      fail('covered', `"${text}"`);
    const ground = groundOf(element);
    const ink = parse(getComputedStyle(element).color);
    if (!ground || ink.alpha < 0.99) fail('contrast', `see-through colour behind or in "${text}"`);
    else if (ratio(ink.rgb, ground) < 4.5)
      fail('contrast', `${ratio(ink.rgb, ground).toFixed(2)}:1 "${text}"`);
  }
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j < words.length; j++) {
      if (words[i].node === words[j].node) continue;
      if (cross(words[i].part, words[j].part, 2))
        fail('overlap', `"${words[i].text}" over "${words[j].text}"`);
    }
  }
  for (const element of document.querySelectorAll(
    '[aria-label], [placeholder], [aria-valuetext]'
  )) {
    if (element.closest('[inert]')) continue;
    for (const name of ['aria-label', 'placeholder', 'aria-valuetext']) {
      const value = element.getAttribute(name);
      if (value && !isWord(value)) fail('words', `${name} "${value}"`);
    }
  }
  return { counts, failures };
}

// What has the keyboard focus now: which control, and whether its ring can be seen.
export function focusedNow() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  const style = getComputedStyle(element);
  const parse = (colour) =>
    colour
      .match(/[\d.]+/g)
      .map(Number)
      .slice(0, 3);
  const luminance = ([r, g, b]) => {
    const part = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
  };
  let ground = [255, 255, 255];
  for (let node = element.parentElement; node; node = node.parentElement) {
    const numbers = getComputedStyle(node)
      .backgroundColor.match(/[\d.]+/g)
      .map(Number);
    if (numbers.length < 4 || numbers[3] >= 0.99) {
      ground = numbers.slice(0, 3);
      break;
    }
  }
  const [high, low] = [luminance(parse(style.outlineColor)), luminance(ground)].sort(
    (a, b) => b - a
  );
  return {
    id: element.dataset.check ?? null,
    what: `${element.tagName.toLowerCase()} "${element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40)}"`,
    ring:
      style.outlineStyle !== 'none' &&
      parseFloat(style.outlineWidth) >= 2 &&
      (high + 0.05) / (low + 0.05) >= 3,
  };
}

// Controls the keyboard must reach, and the roving groups (pads, steps, notes)
// where one Tab stop stands for the group and the arrow keys move inside it.
export function reachable() {
  return [...document.querySelectorAll('[data-check]')]
    .filter((element) => !element.disabled && !element.closest('[inert]'))
    .map((element) => ({
      id: element.dataset.check,
      group: element.closest('[data-roving]')
        ? [...document.querySelectorAll('[data-roving]')].indexOf(element.closest('[data-roving]'))
        : -1,
      what: `${element.tagName.toLowerCase()} "${element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40)}"`,
    }));
}
