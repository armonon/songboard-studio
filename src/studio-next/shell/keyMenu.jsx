// The header's key menu, the same on every screen.
import { KEY_NAMES } from '../instruments/instrumentProtocol.js';
import { Data, cx } from './ui.jsx';
import { W } from './words.js';

export const keyNameOf = (tonic, mode) =>
  `${KEY_NAMES[tonic]} ${(mode === 'major' ? W.major : W.minor).toLowerCase()}`;

const ORDER = ['A', 'B♭', 'B', 'C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭'];

/** Props for <Menu>. `onKey(tonic, mode)`. */
export function keyMenu(tonic, mode, onKey, onFind) {
  const button = (chosen, key, text, onClick) => (
    <button
      type="button"
      key={key}
      aria-pressed={chosen}
      className={cx('sb-btn sb-small', chosen ? 'sb-btn-ink' : 'sb-btn-plain')}
      onClick={onClick}
    >
      {text}
    </button>
  );
  return {
    label: W.key,
    wide: true,
    items: [
      { text: W.keyNoneChoice, hint: W.keyNoneHint, off: true, onPick: () => {} },
      { text: W.keyFind, hint: W.keyFindHint, off: !onFind, onPick: () => onFind?.() },
      W.keyPick,
    ],
    children: (
      <div className="sb-keygrid" role="group" aria-label={W.keyPick}>
        {ORDER.map((name) => {
          const own = KEY_NAMES.indexOf(name);
          return button(tonic === own, name, <Data>{name}</Data>, () => onKey(own, mode));
        })}
        {['minor', 'major'].map((m) =>
          button(mode === m, m, m === 'minor' ? W.minor : W.major, () => onKey(tonic, m))
        )}
      </div>
    ),
  };
}
