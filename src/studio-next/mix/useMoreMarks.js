// A place that scrolls and has more below (or to the right) is marked, so its mark is drawn.
import { useEffect } from 'react';

function mark() {
  const places = document.querySelectorAll('[data-scroll]');
  // Measured with no marks showing: a mark must not be what makes a place scroll.
  places.forEach((place) => place.removeAttribute('data-more'));
  places.forEach((place) => {
    if (place.scrollHeight - place.clientHeight > 4) place.setAttribute('data-more', 'y');
    else if (place.scrollWidth - place.clientWidth > 4) place.setAttribute('data-more', 'x');
  });
}

export function useMoreMarks() {
  useEffect(() => {
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(mark);
    };
    later();
    document.fonts?.ready.then(later);
    window.addEventListener('resize', later);
    // Anything that appears or goes (a fold opening, a list filling) can change it.
    const watch = new MutationObserver(later);
    watch.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      window.removeEventListener('resize', later);
    };
  }, []);
}
