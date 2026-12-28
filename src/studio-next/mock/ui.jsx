// The shared parts of the Blocks look. Every word comes from words.js; anything
// from data.js that is not a word (a project's name, a device) goes in <Data>.
import { W, fill } from './words.js';
import { wave } from './data.js';

export function cx(...names) {
  return names.filter(Boolean).join(' ');
}

// Made-up data, shown as it is. The words check skips it.
export function Data({ children, className }) {
  return (
    <span data-made-up="" className={className}>
      {children}
    </span>
  );
}

// tone: plain (grey face), ink (the screen's one next step), record (red: Record
// and nothing else), bar (on the black action bar), next (the next step, on the
// bar: white), strip (the phone's tab strip). A button that cannot act has a
// dashed outline and muted words.
export function Button({
  children,
  tone = 'plain',
  off = false,
  spoken,
  wide,
  big,
  className,
  anchor,
}) {
  return (
    <button
      type="button"
      className={cx('sb-btn', `sb-btn-${tone}`, wide && 'sb-wide', big && 'sb-big', className)}
      disabled={off}
      aria-label={spoken}
      data-anchor={anchor}
    >
      {children}
    </button>
  );
}

// A switch shows its state: filled dot and an ink outline on, ring off. It is
// never a black fill: black is the next step, or the chosen tab or track.
export function Switch({ children, on = false, off = false, spoken, tone = 'plain', className }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={spoken}
      disabled={off}
      className={cx('sb-btn', 'sb-switch', `sb-btn-${tone}`, on && 'is-on', className)}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

// A box that opens a list of choices. It shows the choice.
export function Choice({ children, spoken, off = false, tone = 'plain', className, anchor }) {
  return (
    <button
      type="button"
      aria-haspopup="listbox"
      aria-label={spoken}
      disabled={off}
      data-anchor={anchor}
      className={cx('sb-btn', 'sb-choice', `sb-btn-${tone}`, className)}
    >
      <span>{children}</span>
      <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
        <path d="M0 0h10L5 6z" />
      </svg>
    </button>
  );
}

// One of a row of choices where exactly one is chosen.
export function Tabs({ spoken, items, chosen, className, tone = 'plain' }) {
  return (
    <div role="tablist" aria-label={spoken} className={cx('sb-tabs', className)}>
      {items.map((item) => (
        <button
          type="button"
          role="tab"
          key={item}
          aria-selected={item === chosen}
          className={cx('sb-btn', `sb-btn-${tone}`, item === chosen && 'is-chosen')}
        >
          {item}
        </button>
      ))}
    </div>
  );
}

// A level you drag: the filled part is the value. `text` is what it reads.
export function Fader({
  label,
  spoken,
  value,
  min = 0,
  max = 100,
  text,
  upright = false,
  tone = 'plain',
  className,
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
      className={cx('sb-fader', upright && 'is-upright', `sb-fader-${tone}`, className)}
      style={{ '--part': part }}
    >
      <span className="sb-fader-fill" aria-hidden="true" />
      <span className="sb-fader-handle" aria-hidden="true" />
      {label && <span className="sb-fader-label">{label}</span>}
      {text && <span className="sb-fader-value">{text}</span>}
    </div>
  );
}

// A level meter. It fills with the track's colour while there is sound (grey
// where there is no track). "Too loud" is never red: the top of every meter is
// a hatched zone, `hold` is the loudest moment so far (an ink line), and when
// the level has reached the zone the zone turns solid ink (`over`).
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

// A drawn waveform. A picture, not a control.
export function Wave({ seed, count = 64, quiet, className }) {
  const bars = wave(seed, count, quiet);
  return (
    <svg
      className={cx('sb-wave', className)}
      viewBox={`0 0 ${count * 3} 24`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {bars.map((height, i) => (
        <rect key={i} x={i * 3} y={12 - height * 11} width="2" height={Math.max(1, height * 22)} />
      ))}
    </svg>
  );
}

export function PaidLabel() {
  return <span className="sb-paid">{W.paid}</span>;
}

// A line that will not go away by itself, under the header. tone: trouble
// (something is wrong: ink, heavy ink edge), caution (something may go wrong:
// amber words, amber edge) or quiet. Never red: red is Record.
export function Notice({ tone = 'trouble', children, action }) {
  return (
    <div
      role={tone === 'quiet' ? 'status' : 'alert'}
      className={cx('sb-notice', `sb-notice-${tone}`)}
    >
      <p>{children}</p>
      {action}
    </div>
  );
}

// The title row of a page: the one way back (top left, an arrow and where it
// goes: never a button that reads like a tab), the name, one line about it.
// backToPhone, titlePhone: on a phone a page can be one step deeper (a group
// of Settings), so its way back and its name differ there.
export function PageHead({ backTo, backToPhone, title, titlePhone, line, children }) {
  return (
    <div className="sb-pagehead">
      <Button tone="clear" className="sb-back">
        <Icon name="back" />
        <span className={cx(backToPhone && 'sb-not-phone')}>{fill(W.backTo, backTo)}</span>
        {backToPhone && <span className="sb-only-phone">{fill(W.backTo, backToPhone)}</span>}
      </Button>
      <div className="sb-pagehead-words">
        <h1>
          <span className={cx(titlePhone && 'sb-not-phone')}>{title}</span>
          {titlePhone && <span className="sb-only-phone">{titlePhone}</span>}
        </h1>
        {line && <p>{line}</p>}
      </div>
      {children && <div className="sb-pagehead-actions">{children}</div>}
    </div>
  );
}

export function Icon({ name }) {
  const paths = {
    play: 'M5 3l14 9-14 9z',
    pause: 'M5 3h5v18H5zM14 3h5v18h-5z',
    start: 'M4 3h3v18H4zM21 3v18L9 12z',
    back: 'M11 4l-8 8 8 8v-6h10v-4H11z',
    forward: 'M9 4l8 8-8 8z',
  };
  return (
    <svg className="sb-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

// Two wordings of one line: "Click" where there is a mouse, "Tap" on a phone.
// The stylesheet shows one.
export function Pointer({ mouse, touch }) {
  return (
    <>
      <span className="sb-for-mouse">{mouse}</span>
      <span className="sb-for-touch">{touch}</span>
    </>
  );
}

// A song as a small stack of its tracks' colours, top to bottom. A picture.
export function Stack({ stems, className }) {
  return (
    <span className={cx('sb-stack', className)} aria-hidden="true">
      {stems.map((stem, i) => (
        <span key={i} className={`stem-${stem}`} />
      ))}
    </span>
  );
}

// The small arrow of a button that opens a menu.
export function Caret() {
  return (
    <svg className="sb-caret" viewBox="0 0 10 6" aria-hidden="true">
      <path d="M0 0h10L5 6z" />
    </svg>
  );
}

// Words that differ between a laptop and a phone (upright or on its side).
export function Sized({ laptop, phone }) {
  return (
    <>
      <span className="sb-not-phone">{laptop}</span>
      <span className="sb-only-phone">{phone}</span>
    </>
  );
}
