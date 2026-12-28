// The shared parts of the Blocks look, working: the same classes as the approved pictures
// (mock/blocks.css), with what a still picture leaves out.
import { useLayoutEffect, useRef } from 'react';
import { W } from '../mock/words.js';

export const cx = (...names) => names.filter(Boolean).join(' ');

/** A name the person gave, not a word of the interface. */
export function Data({ children, className }) {
  return (
    <span data-made-up="" className={className}>
      {children}
    </span>
  );
}

export function Button({ children, tone = 'plain', off, spoken, className, ...rest }) {
  return (
    <button
      type="button"
      className={cx('sb-btn', `sb-btn-${tone}`, className)}
      disabled={off}
      aria-label={spoken}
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
      disabled={off}
      className={cx('sb-btn', 'sb-switch', `sb-btn-${tone}`, on && 'is-on', className)}
      onClick={() => onChange?.(!on)}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function Caret() {
  return (
    <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
      <path d="M0 0h10L5 6z" />
    </svg>
  );
}

export function Choice({ children, spoken, off, tone = 'plain', className, ...rest }) {
  return (
    <button
      type="button"
      aria-haspopup="listbox"
      aria-label={spoken}
      disabled={off}
      className={cx('sb-btn', 'sb-choice', `sb-btn-${tone}`, className)}
      {...rest}
    >
      <span>{children}</span>
      <Caret />
    </button>
  );
}

/** items: [{ text, value, off }]. */
export function Tabs({ spoken, items, chosen, className, tone = 'plain', onChoose }) {
  return (
    <div role="tablist" aria-label={spoken} className={cx('sb-tabs', className)}>
      {items.map((item) => (
        <button
          type="button"
          role="tab"
          key={item.text}
          disabled={item.off}
          aria-selected={item.value === chosen}
          className={cx('sb-btn', `sb-btn-${tone}`, item.value === chosen && 'is-chosen')}
          onClick={() => onChoose?.(item.value)}
        >
          {item.text}
        </button>
      ))}
    </div>
  );
}

/** Drag or arrow keys on anything that is a slider. */
function useSlide({ value, min, max, step, upright, onChange }) {
  const set = (v) => {
    const next = Math.min(max, Math.max(min, Math.round(v / step) * step));
    if (next !== value) onChange?.(Number(next.toFixed(3)));
  };
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      const element = event.currentTarget;
      element.setPointerCapture(event.pointerId);
      element.focus();
      // A drag moves from where the value is, so a press alone changes nothing.
      const box = element.getBoundingClientRect();
      const start = { x: event.clientX, y: event.clientY, value };
      const size = Math.max(60, (upright ? box.height : box.width) - 16);
      const move = (e) => {
        const along = upright ? start.y - e.clientY : e.clientX - start.x;
        set(start.value + (along / size) * (max - min));
      };
      const stop = () => {
        element.removeEventListener('pointermove', move);
        element.removeEventListener('pointerup', stop);
        element.removeEventListener('pointercancel', stop);
      };
      element.addEventListener('pointermove', move);
      element.addEventListener('pointerup', stop);
      element.addEventListener('pointercancel', stop);
    },
    onKeyDown: (event) => {
      const jump = (max - min) / 10;
      const to = {
        ArrowUp: value + step,
        ArrowRight: value + step,
        ArrowDown: value - step,
        ArrowLeft: value - step,
        PageUp: value + jump,
        PageDown: value - jump,
        Home: min,
        End: max,
      }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      set(to);
    },
  };
}

export function Fader({
  label,
  spoken,
  value,
  min = 0,
  max = 100,
  step = 1,
  text,
  upright = false,
  className,
  onChange,
}) {
  const part = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={spoken || label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-orientation={upright ? 'vertical' : 'horizontal'}
      className={cx('sb-fader', upright && 'is-upright', 'sb-fader-plain', className)}
      style={{ '--part': part, touchAction: 'none' }}
      {...useSlide({ value, min, max, step, upright, onChange })}
    >
      <span className="sb-fader-fill" aria-hidden="true" />
      <span className="sb-fader-handle" aria-hidden="true" />
      {label && <span className="sb-fader-label">{label}</span>}
      {text && <span className="sb-fader-value">{text}</span>}
    </div>
  );
}

export function Pan({ spoken, value, text, className, onChange }) {
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={spoken}
      aria-valuemin={-50}
      aria-valuemax={50}
      aria-valuenow={value}
      aria-valuetext={text}
      className={cx('sb-pan', className)}
      style={{ '--at': (value + 50) / 100, touchAction: 'none' }}
      onDoubleClick={() => onChange(0)}
      {...useSlide({ value, min: -50, max: 50, step: 5, upright: false, onChange })}
    >
      <span className="sb-pan-line" aria-hidden="true" />
      <span className="sb-pan-knob" aria-hidden="true" />
      <span className="sb-pan-text">{text}</span>
    </div>
  );
}

export function Meter({ spoken, value, hold, over = false, upright = true, className }) {
  return (
    <div
      role="meter"
      aria-label={spoken}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={over ? W.tooLoud : undefined}
      className={cx('sb-meter', upright && 'is-upright', over && 'is-over', className)}
      style={{ '--part': value, '--hold': hold ?? value }}
    >
      <span className="sb-meter-fill" aria-hidden="true" />
      <span className="sb-meter-zone" aria-hidden="true" />
      <span className="sb-meter-hold" aria-hidden="true" />
    </div>
  );
}

export function Icon({ name }) {
  const paths = {
    play: 'M5 3l14 9-14 9z',
    pause: 'M5 3h5v18H5zM14 3h5v18h-5z',
    start: 'M4 3h3v18H4zM21 3v18L9 12z',
    back: 'M11 4l-8 8 8 8v-6h10v-4H11z',
  };
  return (
    <svg className="sb-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

export function Stack({ stems, className }) {
  return (
    <span className={cx('sb-stack', className)} aria-hidden="true">
      {stems.map((stem, i) => (
        <span key={i} className={`stem-${stem}`} />
      ))}
    </span>
  );
}

/**
 * A menu under the control that opened it. It takes the focus, arrows move inside it,
 * Escape or a press outside closes it and the focus goes back.
 */
export function Menu({ anchor, label, wide, items, children, onClose }) {
  const menu = useRef(null);
  useLayoutEffect(() => {
    const element = menu.current;
    const box = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = element;
    if (window.innerWidth >= 700) {
      const below = box.bottom + 4 + height <= window.innerHeight - 8;
      const top = below ? box.bottom + 4 : box.top - 4 - height;
      element.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`;
      element.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    }
    element.querySelector('input, [role^="menuitem"]:not(:disabled)')?.focus();
    return () => anchor.isConnected && anchor.focus();
  }, [anchor]);

  const keys = (event) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const all = [...menu.current.querySelectorAll('input, [role^="menuitem"]:not(:disabled)')];
    const at = all.indexOf(document.activeElement);
    const next = at + (event.key === 'ArrowDown' ? 1 : -1);
    all[(next + all.length) % all.length]?.focus();
  };

  return (
    <div
      className="sb-scrim is-menu"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={menu}
        className={cx('sb-menu', wide && 'is-wide')}
        role="menu"
        aria-label={label}
        tabIndex={-1}
        data-roving=""
        data-scroll="y"
        onKeyDown={keys}
      >
        {children}
        {items.map((item, i) =>
          item.head ? (
            <p key={i} className="sb-menu-head">
              {item.head}
            </p>
          ) : (
            <button
              type="button"
              key={i}
              role={item.chosen === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.chosen}
              disabled={item.off}
              tabIndex={-1}
              className="sb-btn sb-btn-clear sb-menuitem"
              onClick={item.act}
            >
              {item.chosen !== undefined && (
                <span className={cx('sb-dot', item.chosen && 'is-full')} aria-hidden="true" />
              )}
              <span className="sb-menuitem-words">
                <span data-made-up={item.made ? '' : undefined}>{item.text}</span>
                {item.hint && <small>{item.hint}</small>}
              </span>
              {item.paid && <span className="sb-paid">{W.paid}</span>}
            </button>
          )
        )}
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}
