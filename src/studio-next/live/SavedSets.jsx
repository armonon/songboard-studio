// The sets recorded on this device: open one, or delete it and the songs only it used.
import { useState } from 'react';
import { Box } from '../shell/overlays.jsx';
import { Button, Data } from '../shell/ui.jsx';
import { W } from '../shell/words.js';

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function SavedSets({ sets, onOpen, onDelete, onClose }) {
  const [sure, setSure] = useState(null);
  const [failed, setFailed] = useState(false);
  return (
    <Box title="Saved sets" onClose={onClose}>
      {!sets.length && <p>No saved sets.</p>}
      <ul className="lv-sets">
        {sets.map(({ made, names, seconds }) => {
          const when = new Date(made).toLocaleString();
          return (
            <li key={made}>
              <span>
                <Data>{names.join(' + ')}</Data>
                <small>
                  {when} · {clock(seconds)}
                </small>
              </span>
              <Button spoken={'Open set from ' + when} onClick={() => onOpen(made)}>
                {W.open}
              </Button>
              <Button
                tone={sure === made ? 'ink' : 'plain'}
                spoken={(sure === made ? W.deleteForGood : 'Delete') + ', set from ' + when}
                onClick={async () => {
                  if (sure !== made) return setSure(made);
                  setSure(null);
                  try {
                    await onDelete(made);
                    setFailed(false);
                  } catch {
                    setFailed(true);
                  }
                }}
              >
                {sure === made ? W.deleteForGood : 'Delete'}
              </Button>
            </li>
          );
        })}
      </ul>
      {failed && <p role="alert">That set could not be deleted.</p>}
      {sets.length > 0 && (
        <p>
          Deleting a set also deletes songs no other set uses. A project you opened from it stays in
          the Library.
        </p>
      )}
    </Box>
  );
}
