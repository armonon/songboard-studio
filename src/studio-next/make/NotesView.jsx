// Bass and keys: a note grid in the project's key, with piano keys to hear each row.
import { Button, Data, cx, drag, roving } from '../shell/ui.jsx';
import { W, fill } from '../shell/words.js';
import { KEY_NAMES } from '../instruments/instrumentProtocol.js';
import { inKey, noteRows, scaleOf } from './project.js';

export const noteName = (note) => `${KEY_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
const LENGTH = 1; // beats: a new note

export function NotesView({ project, track, keyName, chosen, noMidi, onHear, onHearEnd, edit }) {
  const rows = noteRows(project, track);
  const beats = track.bars * 4;
  const snap = project.snap;
  const snapped = (beat) => (snap ? Math.floor(beat / snap + 1e-6) * snap : beat);
  const scale = scaleOf(project);
  const hidden = 12 - new Set(rows.map((n) => n % 12)).size;

  const addAt = (event) => {
    if (event.target !== event.currentTarget || event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    const row = Math.floor(((event.clientY - box.top) / box.height) * rows.length);
    const beat = ((event.clientX - box.left) / box.width) * beats;
    edit.add(rows[row], Math.min(snapped(beat), beats - (snap || 0.25)), LENGTH);
  };

  // A drag moves the note; a drag from its right end makes it longer. A press that does not
  // move chooses it, and on the chosen note takes it out.
  const press = (event, index) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const note = track.notes[index];
    const area = event.currentTarget.parentElement.getBoundingClientRect();
    const own = event.currentTarget.getBoundingClientRect();
    const resizing = event.clientX > own.right - Math.min(12, own.width / 3);
    const at = { x: event.clientX, y: event.clientY };
    const was = chosen === index;
    let moved = false;
    edit.choose(index);
    drag(
      event,
      (e) => {
        if (!moved && Math.hypot(e.clientX - at.x, e.clientY - at.y) < 5) return;
        moved = true;
        const by = ((e.clientX - at.x) / area.width) * beats;
        const step = snap || 0.0625;
        const rounded = Math.round(by / step) * step;
        if (resizing)
          edit.change(index, {
            length: Math.max(step, Math.min(beats - note.beat, note.length + rounded)),
          });
        else {
          const up = Math.round(((at.y - e.clientY) / area.height) * rows.length);
          const row = Math.max(0, Math.min(rows.length - 1, rows.indexOf(note.note) - up));
          edit.change(index, {
            note: rows[row],
            beat: Math.max(0, Math.min(beats - step, note.beat + rounded)),
          });
        }
      },
      (e) => {
        if (!moved && was && e.type === 'pointerup') edit.remove(index);
      }
    );
  };

  const keys = (event, index) => {
    const note = track.notes[index];
    const step = snap || 0.25;
    const row = rows.indexOf(note.note);
    if (event.key === 'Delete' || event.key === 'Backspace') edit.remove(index);
    else if (event.key === 'Enter' || event.key === ' ') edit.choose(index);
    else if (event.shiftKey && event.key.startsWith('Arrow')) {
      // Shift and an arrow moves the note; the arrows alone move between notes.
      if (event.key === 'ArrowLeft') edit.change(index, { beat: Math.max(0, note.beat - step) });
      else if (event.key === 'ArrowRight')
        edit.change(index, { beat: Math.min(beats - step, note.beat + step) });
      else if (event.key === 'ArrowUp' && row > 0) edit.change(index, { note: rows[row - 1] });
      else if (event.key === 'ArrowDown' && row < rows.length - 1)
        edit.change(index, { note: rows[row + 1] });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const tabbed = chosen ?? 0;
  return (
    <div className="sb-roll-wrap">
      <p className="sb-roll-line">
        {project.scaleLock && `${fill(W.scaleLockHint, keyName, hidden)} `}
        <span className="sb-for-mouse">{W.keysHint}</span>
        <span className="sb-for-touch">{W.keysHintTouch}</span>
      </p>
      {track.notes.length === 0 && (
        <p>
          <Button onClick={edit.start}>{W.startNotes}</Button>
        </p>
      )}
      {noMidi && (
        <p className="sb-roll-line sb-warn">
          {W.noMidi} {W.useChrome}
        </p>
      )}
      <div
        className={cx('sb-roll', track.id === 'bass' ? 'stem-bas' : 'stem-key')}
        data-scroll="xy"
        style={rows.length > 17 ? { overflowY: 'auto' } : undefined}
      >
        <div
          className="sb-rollrows"
          role="group"
          aria-label={W.pianoKeys}
          style={rowsStyle(rows.length)}
          onKeyDown={roving}
        >
          <span className="sb-rollcorner" aria-hidden="true" />
          {rows.map((note, i) => (
            <button
              type="button"
              key={note}
              tabIndex={i === 0 ? 0 : -1}
              aria-label={fill(W.hearNote, noteName(note))}
              className={cx('sb-key', note % 12 === project.key && 'is-root')}
              data-dense=""
              data-off-key={inKey(note, project.key, scale) ? undefined : ''}
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                onHear(note);
                drag(
                  e,
                  () => {},
                  () => onHearEnd(note)
                );
              }}
              onClick={(e) => {
                if (e.detail !== 0) return;
                onHear(note);
                setTimeout(() => onHearEnd(note), 250);
              }}
            >
              <Data>{noteName(note)}</Data>
            </button>
          ))}
        </div>
        <div className="sb-rollmain" style={rows.length > 17 ? tall(rows.length) : undefined}>
          <div
            className="sb-rollbars"
            aria-hidden="true"
            style={{ gridTemplateColumns: `repeat(${track.bars}, 1fr)` }}
          >
            {Array.from({ length: track.bars }, (_, bar) => (
              <span key={bar}>{bar + 1}</span>
            ))}
          </div>
          <div
            className="sb-rollarea"
            role="group"
            aria-label={fill(W.notesOf, keyName)}
            style={{
              backgroundSize: `${100 / track.bars}% 100%, 100% calc(100% / ${rows.length})`,
            }}
            onPointerDown={addAt}
            onKeyDown={roving}
          >
            {track.notes.map((note, i) => {
              const row = rows.indexOf(note.note);
              if (row < 0 || note.beat >= beats) return null;
              return (
                <button
                  type="button"
                  key={i}
                  tabIndex={i === tabbed ? 0 : -1}
                  aria-pressed={i === chosen}
                  aria-label={fill(
                    W.noteAt,
                    noteName(note.note),
                    Math.floor(note.beat / 4) + 1,
                    Math.floor(note.beat % 4) + 1
                  )}
                  className={cx('sb-rollnote', i === chosen && 'is-chosen')}
                  data-dense=""
                  style={{
                    left: `${(note.beat / beats) * 100}%`,
                    width: `${(Math.min(note.length, beats - note.beat) / beats) * 100}%`,
                    top: `${(row / rows.length) * 100}%`,
                    height: `${100 / rows.length}%`,
                    touchAction: 'none',
                  }}
                  onPointerDown={(e) => press(e, i)}
                  onKeyDown={(e) => keys(e, i)}
                />
              );
            })}
          </div>
        </div>
        <i className="sb-moresign" aria-hidden="true" />
      </div>
    </div>
  );
}

const rowsStyle = (count) => ({
  gridTemplateRows: `20px repeat(${count}, minmax(0, 1fr))`,
  ...(count > 17 ? tall(count) : null),
});
// Unlocked, every half step has a row: they keep their height and the grid scrolls.
const tall = (count) => ({ height: 20 + count * 24 });
