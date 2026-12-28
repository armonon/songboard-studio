// The Blocks controls of the design lock, made to work. Same classes as the mock's ui.jsx
// (the look), with handlers (the mock's are pictures only).
import { useEffect, useLayoutEffect, useRef } from 'react';
import { W } from './words.js';

export const cx = (...names) => names.filter(Boolean).join(' ');

/** Data that is not one of the product's words (a project's or a file's name, a figure). */
export function Data({ children, className }) {
  return (
    <span data-made-up="" className={className}>
      {children}
    </span>
  );
}

export function Caret() {
  return (
    <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
      <path d="M0 0h10L5 6z" />
    </svg>
  );
}

const ICONS = {
  play: 'M5 3l14 9-14 9z',
  pause: 'M5 3h5v18H5zM14 3h5v18h-5z',
  start: 'M4 3h3v18H4zM21 3v18L9 12z',
  back: 'M11 4l-8 8 8 8v-6h10v-4H11z',
};
export function Icon({ name }) {
  return (
    <svg className="sb-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

// A control with no handler cannot act: it is outlined, with muted words.
export function Button({ children, tone = 'plain', off, spoken, className, onClick, ...rest }) {
  return (
    <button
      type="button"
      className={cx('sb-btn', `sb-btn-${tone}`, className)}
      disabled={off || !onClick}
      aria-label={spoken}
      onClick={onClick}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Switch({ children, on = false, off, spoken, tone = 'plain', className, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={spoken}
      disabled={off || !onChange}
      className={cx('sb-btn', 'sb-switch', `sb-btn-${tone}`, on && 'is-on', className)}
      onClick={() => onChange(!on)}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function Choice({ children, spoken, off, tone = 'plain', className, open, onOpen }) {
  return (
    <button
      type="button"
      aria-haspopup="listbox"
      aria-expanded={open ? true : undefined}
      aria-label={spoken}
      disabled={off || !onOpen}
      className={cx('sb-btn', 'sb-choice', `sb-btn-${tone}`, className)}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <span>{children}</span>
      <Caret />
    </button>
  );
}

/** items: [{ key, label, spoken }]. Exactly one is chosen. */
export function Tabs({ spoken, items, chosen, onChoose, className, tone = 'plain' }) {
  return (
    <div role="tablist" aria-label={spoken} className={cx('sb-tabs', className)}>
      {items.map((item) => (
        <button
          type="button"
          role="tab"
          key={item.key}
          aria-selected={item.key === chosen}
          aria-label={item.spoken}
          disabled={!onChoose && item.key !== chosen}
          className={cx('sb-btn', `sb-btn-${tone}`, item.key === chosen && 'is-chosen')}
          onClick={() => onChoose?.(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** Follows the pointer from a press until it is let go. */
export function drag(event, onMove, onDone) {
  const move = (e) => onMove(e);
  const done = (e) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', done);
    removeEventListener('pointercancel', done);
    onDone?.(e);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', done);
  addEventListener('pointercancel', done);
}

export function Fader({ label, spoken, value, min, max, step = 1, text, className, onChange }) {
  const part = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const set = (next) => {
    const snapped = Math.min(max, Math.max(min, Math.round(next / step) * step));
    if (snapped !== value) onChange(snapped);
  };
  const press = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = (e) => set(min + ((e.clientX - box.left - 10) / (box.width - 20)) * (max - min));
    event.currentTarget.focus();
    at(event);
    drag(event, at);
  };
  const keys = (event) => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 };
    if (by[event.key]) set(value + by[event.key] * step);
    else if (event.key === 'Home') set(min);
    else if (event.key === 'End') set(max);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={spoken || label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-orientation="horizontal"
      className={cx('sb-fader', 'sb-fader-plain', className)}
      style={{ '--part': part, touchAction: 'none' }}
      onPointerDown={press}
      onKeyDown={keys}
    >
      <span className="sb-fader-fill" aria-hidden="true" />
      <span className="sb-fader-handle" aria-hidden="true" />
      {label && <span className="sb-fader-label">{label}</span>}
      {text && <span className="sb-fader-value">{text}</span>}
    </div>
  );
}

// Inside a group of pads, steps or notes the arrow keys move; Tab leaves the group.
export function roving(event) {
  const to = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const way = to[event.key];
  if (!way || event.metaKey || event.ctrlKey || event.altKey) return false;
  const from = document.activeElement;
  if (!event.currentTarget.contains(from) || from === event.currentTarget) return false;
  const a = from.getBoundingClientRect();
  let best = null;
  let score = Infinity;
  for (const item of event.currentTarget.querySelectorAll('button:not([disabled])')) {
    if (item === from) continue;
    const b = item.getBoundingClientRect();
    const dx = b.left + b.width / 2 - (a.left + a.width / 2);
    const dy = b.top + b.height / 2 - (a.top + a.height / 2);
    const along = dx * way[0] + dy * way[1];
    const across = Math.abs(dx * way[1]) + Math.abs(dy * way[0]);
    if (along < 2) continue;
    const cost = along + across * 4;
    if (cost < score) {
      score = cost;
      best = item;
    }
  }
  if (!best) return false;
  event.preventDefault();
  best.focus();
  return true;
}

// The colour a place stands on: its own ground, or that of what holds it.
function groundOf(place) {
  for (let node = place; node; node = node.parentElement) {
    const colour = getComputedStyle(node).backgroundColor;
    const parts = (colour.match(/[\d.]+/g) || []).map(Number);
    if (parts.length === 3 || parts[3] >= 0.99) return colour;
  }
  return 'rgb(255, 255, 255)';
}

/** Puts the mark on every place that scrolls and has more (see the stylesheet). The mark is a
 * solid band of the place's own ground, so nothing that scrolls shows through under it. */
export function useMoreMarks(root) {
  useLayoutEffect(() => {
    const settle = () => {
      for (const place of root.current?.querySelectorAll('[data-scroll]') || []) {
        place.removeAttribute('data-more');
        if (place.scrollHeight - place.clientHeight > 4) place.setAttribute('data-more', 'y');
        else if (place.scrollWidth - place.clientWidth > 4) place.setAttribute('data-more', 'x');
        const mark = [...place.children].find((child) => child.classList.contains('sb-moresign'));
        if (mark) mark.style.background = groundOf(place);
      }
    };
    settle();
    addEventListener('resize', settle);
    return () => removeEventListener('resize', settle);
  });
}

// A menu under the control that opened it. items: { text, hint, chosen, plain, off, data,
// onPick, stay }, or a string (a heading). Escape and a press outside close it.
export function Menu({ anchor, label, items, wide, onClose, children }) {
  const box = useRef(null);
  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu || !anchor || innerWidth < 700) return;
    const from = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu;
    const left = Math.max(8, Math.min(from.left, innerWidth - width - 8));
    const below = from.bottom + 4 + height <= innerHeight - 8;
    const wanted = below ? from.bottom + 4 : from.top - 4 - height;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, Math.min(wanted, innerHeight - height - 8))}px`;
  });
  useEffect(() => {
    const menu = box.current;
    (menu.querySelector('[tabindex="0"]') || menu.querySelector('button'))?.focus();
    return () => anchor?.isConnected && anchor.focus();
  }, [anchor]);
  const keys = (event) => {
    if (event.key === 'Escape') onClose();
    else if (!roving(event)) return;
    event.stopPropagation();
  };
  const first = items.findIndex((item) => item && typeof item !== 'string' && !item.off);
  return (
    <div
      className="sb-scrim is-menu"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={box}
        className={cx('sb-menu', wide && 'is-wide')}
        role="menu"
        aria-label={label}
        data-scroll="y"
        onKeyDown={keys}
      >
        {children}
        {items.map((item, i) => {
          if (!item) return null;
          if (typeof item === 'string')
            return (
              <p key={i} className="sb-menu-head">
                {item}
              </p>
            );
          return (
            <button
              type="button"
              key={i}
              role={item.plain ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.plain ? undefined : Boolean(item.chosen)}
              aria-label={item.spoken}
              disabled={item.off}
              tabIndex={i === first ? 0 : -1}
              className={cx('sb-btn sb-btn-clear sb-menuitem', item.stem && `stem-${item.stem}`)}
              onClick={() => {
                item.onPick();
                if (!item.stay) onClose();
              }}
            >
              {item.stem && <span className="sb-chip" aria-hidden="true" />}
              {!item.plain && !item.stem && (
                <span className={cx('sb-dot', item.chosen && 'is-full')} aria-hidden="true" />
              )}
              <span className="sb-menuitem-words">
                {item.data ? <Data>{item.text}</Data> : <span>{item.text}</span>}
                {item.hint && <small>{item.hint}</small>}
              </span>
              {item.paid && <span className="sb-paid">{W.paid}</span>}
            </button>
          );
        })}
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}
