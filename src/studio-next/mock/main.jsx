// Draws one scene, chosen by ?scene=. With no scene it lists them all.
import { createRoot } from 'react-dom/client';
import '../../fonts.css';
import './blocks.css';
import { SCENES, scene } from './scenes.jsx';

// What the app does and a still picture cannot: a place that scrolls and has
// more below (or to the right) is marked, so its mark is drawn; a menu is put
// under the control that opened it.
function settle() {
  for (const menu of document.querySelectorAll('.sb-menu[data-for]')) {
    const from = [...document.querySelectorAll(`[data-anchor="${menu.dataset.for}"]`)].find(
      (item) => item.getClientRects().length
    );
    // On a phone a menu is a sheet from the bottom: the stylesheet places it.
    if (!from || innerWidth < 700 || innerHeight < 500) continue;
    const box = from.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.max(8, Math.min(box.left, innerWidth - width - 8));
    const below = box.bottom + 4 + height <= innerHeight - 8;
    const wanted = below ? box.bottom + 4 : box.top - 4 - height;
    const top = Math.max(8, Math.min(wanted, innerHeight - height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }
  // On a phone a list that scrolls keeps what is chosen in view.
  if (innerWidth < 700 || innerHeight < 500) {
    for (const item of document.querySelectorAll('[data-keep-in-view]')) {
      const place = item.closest('[data-scroll]');
      if (!place) continue;
      const box = item.getBoundingClientRect();
      const frame = place.getBoundingClientRect();
      place.scrollTop += box.top + box.height / 2 - (frame.top + frame.height / 2);
      place.scrollLeft += box.left + box.width / 2 - (frame.left + frame.width / 2);
    }
  }
  // Measured with no marks showing: a mark must not be what makes a place scroll.
  for (const place of document.querySelectorAll('[data-more]')) place.removeAttribute('data-more');
  for (const place of document.querySelectorAll('[data-scroll]')) {
    const down = place.scrollHeight - place.clientHeight > 4;
    const across = place.scrollWidth - place.clientWidth > 4;
    if (down) place.setAttribute('data-more', 'y');
    else if (across) place.setAttribute('data-more', 'x');
    else place.removeAttribute('data-more');
    // The mark is a band of the place's own ground along its edge, so what
    // scrolls is cut at the band and nothing shows through under the mark.
    const mark = [...place.children].find((child) => child.classList.contains('sb-moresign'));
    if (mark) {
      let ground = 'rgb(255, 255, 255)';
      for (let node = place; node; node = node.parentElement) {
        const colour = getComputedStyle(node).backgroundColor;
        const parts = colour.match(/[\d.]+/g).map(Number);
        if (parts.length < 4 || parts[3] >= 0.99) {
          ground = colour;
          break;
        }
      }
      mark.style.background = ground;
    }
  }
  document.documentElement.dataset.settled = 'yes';
}

const name = new URLSearchParams(location.search).get('scene');
const found = scene(name);
createRoot(document.getElementById('root')).render(
  found ? (
    found.render()
  ) : (
    <ul data-made-up="">
      {SCENES.map((item) => (
        <li key={item.name}>
          <a href={`?scene=${item.name}`}>{item.name}</a>
        </li>
      ))}
    </ul>
  )
);
document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(settle)));
addEventListener('resize', settle);
