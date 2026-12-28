// The shell's own menus and boxes. They are drawn inside the screen's `.sb`.
import { useEffect, useRef, useState } from 'react';
import { keyNameOf } from './keyMenu.jsx';
import { Button, Menu } from './ui.jsx';
import { W, fill } from './words.js';

export function ProjectMenu({
  anchor,
  onClose,
  onRename,
  onNew,
  onOpen,
  onSaveCopy,
  onVersions,
  onBringIn,
  onFreeSpace,
  onFindFiles,
}) {
  const item = (text, more) => ({
    text,
    plain: true,
    off: !more.onPick,
    onPick: () => {},
    ...more,
  });
  return (
    <Menu
      anchor={anchor}
      label={W.projectMenu}
      onClose={onClose}
      items={[
        item(W.renameProject, { onPick: onRename, stay: true }),
        item(W.saveCopy, { onPick: onSaveCopy }),
        item(W.earlierVersions, {
          hint: W.earlierVersionsHint,
          onPick: onVersions,
          stay: true,
        }),
        item(W.keepOnline, { paid: true }),
        W.projectMenuOther,
        item(W.newProject, { onPick: onNew }),
        item(W.openProject, { onPick: onOpen, stay: true }),
        item(W.bringIn, { onPick: onBringIn }),
        onFindFiles && item(W.findFiles, { onPick: onFindFiles, stay: true }),
        onFreeSpace && item(W.freeSpace, { onPick: onFreeSpace, stay: true }),
      ]}
    />
  );
}

const gigabytes = (bytes) => (bytes / 1e9).toFixed(2);

export function RenameBox({ name, onDone, onClose }) {
  const [value, setValue] = useState(name);
  const input = useRef(null);
  useEffect(() => input.current.select(), []);
  return (
    <div className="sb-scrim is-centre">
      <form
        className="sb-box"
        role="dialog"
        aria-modal="true"
        aria-label={W.renameProject}
        onSubmit={(event) => {
          event.preventDefault();
          onDone(value);
        }}
        onKeyDown={(event) => event.key === 'Escape' && onClose()}
      >
        <h2>{W.renameProject}</h2>
        <input
          ref={input}
          className="sb-name"
          aria-label={W.project}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <div className="sb-row">
          <button type="submit" className="sb-btn sb-btn-ink">
            {W.done}
          </button>
          <Button onClick={onClose}>{W.cancel}</Button>
        </div>
      </form>
    </div>
  );
}

export function ProblemBox({ problem, onClose }) {
  return (
    <div className="sb-scrim is-centre">
      <div
        className="sb-box"
        role="alertdialog"
        aria-modal="true"
        aria-label={problem === 'newer' ? W.newerTitle : W.openFailed}
      >
        <h2>{problem === 'newer' ? W.newerTitle : W.openFailed}</h2>
        {problem === 'newer' && <p>{W.newerHow}</p>}
        <div className="sb-row">
          {problem === 'newer' && (
            <Button tone="ink" onClick={() => location.reload()}>
              {W.reload}
            </Button>
          )}
          <Button onClick={onClose}>{W.cancel}</Button>
        </div>
      </div>
    </div>
  );
}

const when = (n) =>
  new Date(n).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export function VersionsMenu({ anchor, onClose, session, onPick }) {
  const [found, setFound] = useState(null);
  useEffect(() => {
    let gone = false;
    session.versions().then((list) => !gone && setFound(list));
    return () => {
      gone = true;
    };
  }, [session]);
  if (!found) return null;
  return (
    <Menu
      anchor={anchor}
      label={W.earlierVersions}
      onClose={onClose}
      items={
        found.length
          ? found.map(({ n, doc }) => ({
              text: when(n),
              data: true,
              hint: `${doc.tempoMap[0].bpm} ${W.bpm} · ${keyNameOf(doc.key.tonic, doc.key.mode)}`,
              plain: true,
              onPick: () => onPick(n),
            }))
          : [W.noVersions, W.noVersionsHint]
      }
    />
  );
}

/** A box over the screen with a title, what it says, and its buttons. */
export function Box({ title, onClose, children }) {
  return (
    <div className="sb-scrim is-centre">
      <div
        className="sb-box"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(event) => event.key === 'Escape' && onClose()}
      >
        <h2>{title}</h2>
        {children}
        <div className="sb-row">
          <Button onClick={onClose} autoFocus>
            {W.close}
          </Button>
        </div>
      </div>
    </div>
  );
}

const megabytes = (bytes) => (bytes / 1e6).toFixed(1);

/** `find(history)`: { ids, bytes } of the recordings that would go. */
export function FreeSpaceBox({ session, find, onDelete, onClose }) {
  const [found, setFound] = useState(null);
  const [sure, setSure] = useState(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    Promise.all([find(true), find(false), session.usage()]).then(
      ([unused, older, usage]) => !gone && setFound({ unused, older, usage })
    );
    return () => {
      gone = true;
    };
  }, [find, session, round]);
  const choose = (key, text, how, list) => (
    <div>
      <Button
        tone={sure === key ? 'ink' : 'plain'}
        off={!list.ids.length}
        onClick={async () => {
          if (sure !== key) return setSure(key);
          setSure(null);
          setFound(null);
          await onDelete(key === 'history', list.ids);
          setRound((n) => n + 1);
        }}
      >
        {sure === key ? W.deleteForGood : fill(text, megabytes(list.bytes))}
      </Button>
      <p>{how}</p>
    </div>
  );
  return (
    <Box title={W.freeSpace} onClose={onClose}>
      {!found && <p>{W.loading}</p>}
      {found?.usage && (
        <p>{fill(W.storage, gigabytes(found.usage.used), gigabytes(found.usage.quota))}</p>
      )}
      {found && choose('unused', W.freeUnused, W.freeUnusedHow, found.unused)}
      {found && choose('history', W.freeHistory, W.freeHistoryHow, found.older)}
      {found && !found.older.ids.length && <p>{W.freeNothing}</p>}
    </Box>
  );
}
