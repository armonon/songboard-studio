// The Library: a drawer over whatever is shown, with the projects on this device and the loops.
// Given `chooser` ({ title, onPick(doc) }) it only picks a project: it opens and changes
// nothing, and hands the stored document to onPick before it closes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StartArt } from './art.jsx';
import { erase, leftOver, openElsewhere, rowOf } from './library.js';
import { RenameBox } from './overlays.jsx';
import { Button, Data, Menu, Tabs, cx, useMoreMarks } from './ui.jsx';
import { W, fill } from './words.js';

const gigabytes = (bytes) => {
  const value = bytes / 1e9;
  return value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
};

export function Library({
  session,
  chooser,
  onClose,
  onOpen,
  onNew,
  onFile,
  onBringIn,
  starts = [],
  locks,
  recordings,
}) {
  const [found, setFound] = useState(null); // { docs, open, usage }
  const [tab, setTab] = useState(W.projects);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(null);
  const [over, setOver] = useState(null); // { kind: 'more' | 'rename', anchor }
  const [deleted, setDeleted] = useState([]); // [{ id, name }], the last one last
  const pending = useRef([]);
  const shut = useRef(false);
  const box = useRef(null);
  const current = session.state.history?.now.id;
  useMoreMarks(box);

  const read = useCallback(async () => {
    const [docs, open, usage] = await Promise.all([
      session.list(),
      openElsewhere(session.state.history?.now.id, locks),
      session.usage(),
    ]);
    setFound({ docs, open, usage });
    return { docs, open };
  }, [session, locks]);

  useEffect(() => {
    shut.current = false;
    erase(session, leftOver(session), { locks, recordings })
      .catch(() => {})
      .then(read);
    addEventListener('focus', read);
    return () => {
      shut.current = true;
      removeEventListener('focus', read);
      // Closed: what was deleted can no longer be brought back, so its room is given up.
      const ids = pending.current;
      pending.current = [];
      erase(session, ids, { locks, recordings }).catch(() => {});
    };
  }, [session, locks, recordings, read]);

  // The keyboard starts in the drawer and goes back to where it was.
  useEffect(() => {
    const before = document.activeElement;
    box.current.querySelector('button').focus();
    return () => before?.isConnected && before.focus?.();
  }, []);

  // Escape closes it, also when what had the keyboard has gone (a deleted project's button).
  useEffect(() => {
    const down = (event) => {
      if (event.key !== 'Escape') return;
      if (event.target === document.body || box.current.contains(event.target)) onClose();
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, [onClose]);

  const rows = useMemo(() => found?.docs.map((doc) => rowOf(doc)) ?? [], [found]);
  const wanted = query.trim().toLocaleLowerCase();
  const shown = rows.filter((row) => row.name.toLocaleLowerCase().includes(wanted));
  const chosen =
    shown.find((row) => row.id === picked) ??
    shown.find((row) => row.id === current) ??
    shown[0] ??
    null;
  const elsewhere = Boolean(chosen && found.open.has(chosen.id));
  const loops = !chooser && tab === W.loops;
  const none = found && !rows.length;

  const open = (id) => {
    if (!chooser) return onOpen(id);
    chooser.onPick(found.docs.find((d) => d.id === id));
    onClose();
  };
  const duplicate = async () => {
    const made = await session.duplicate(chosen.id, (name) => fill(W.copyName, name));
    await read();
    if (made) setPicked(made.id);
  };
  const remove = async () => {
    const { id, name } = chosen;
    // Asked again now: another tab may have opened it since the list was read.
    if ((await openElsewhere(current, locks)).has(id)) return read();
    session.remove(id);
    // Closed while it was being asked: there is no Undo left to wait for.
    if (shut.current) return erase(session, [id], { locks, recordings });
    pending.current = [...pending.current, id];
    setDeleted((list) => [...list, { id, name }]);
    await read();
    box.current?.querySelector('input').focus();
  };
  const undo = async () => {
    const { id } = deleted.at(-1);
    session.restore(id);
    pending.current = pending.current.filter((one) => one !== id);
    setDeleted((list) => list.slice(0, -1));
    await read();
    setPicked(id);
  };

  const title = chooser?.title ?? W.library;
  return (
    <>
      <div
        className="sb-scrim"
        inert={over ? '' : undefined}
        onPointerDown={(event) => event.target === event.currentTarget && onClose()}
      >
        <aside ref={box} className="sb-drawer" role="dialog" aria-modal="true" aria-label={title}>
          <div className="sb-drawer-head">
            <h2>{title}</h2>
            <Button onClick={onClose}>{W.close}</Button>
          </div>
          {!chooser && (
            <Tabs
              spoken={W.library}
              items={[W.projects, W.loops].map((w) => ({ key: w, label: w }))}
              chosen={tab}
              onChoose={setTab}
            />
          )}
          <input
            type="search"
            className="sb-search"
            aria-label={loops ? W.searchLoops : W.searchProjects}
            placeholder={loops ? W.searchLoops : W.searchProjects}
            disabled={loops}
            value={loops ? '' : query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {loops && (
            <div className="sb-drawer-empty" data-scroll="list">
              <p className="sb-hint-title">{W.noLoops}</p>
            </div>
          )}
          {!loops && none && (
            <div className="sb-drawer-empty" data-scroll="list">
              <p className="sb-hint-title">{W.noProjects}</p>
              <p>{W.noProjectsHint}</p>
              {starts.length > 0 && (
                <div className="sb-tiles is-small">
                  {starts.map(([kind, name, hint, go]) => (
                    <button type="button" key={kind} className="sb-tile" onClick={go}>
                      <StartArt kind={kind} />
                      <span className="sb-tile-words">
                        <strong>{name}</strong>
                        <span>{hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <i className="sb-moresign" aria-hidden="true" />
            </div>
          )}
          {!loops && !none && (
            <ul className="sb-list" data-scroll="list">
              {found && !shown.length && <li className="sb-quiet">{W.nothingFound}</li>}
              {shown.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    aria-pressed={row === chosen}
                    className={cx('sb-listrow sb-projectrow', row === chosen && 'is-chosen')}
                    onClick={() => setPicked(row.id)}
                    onDoubleClick={() => open(row.id)}
                  >
                    <span className="sb-stack" aria-hidden="true">
                      {row.stems.map((stem) => (
                        <span key={stem} className={`stem-${stem}`} />
                      ))}
                    </span>
                    <span className="sb-listrow-words">
                      <Data className="sb-list-name">{row.name}</Data>
                      {row.tempo && (
                        <small>{fill(W.projectMeta, row.tempo, row.key, row.length)}</small>
                      )}
                      {found.open.has(row.id) && <small>{W.openTab}</small>}
                    </span>
                    <Data className="sb-list-date">{row.date}</Data>
                  </button>
                </li>
              ))}
              <li className="sb-moresign" aria-hidden="true" />
            </ul>
          )}
          <div className="sb-drawer-foot">
            {deleted.length > 0 && (
              <div className="sb-row sb-drawer-said">
                <p role="status">{fill(W.projectDeleted, deleted.at(-1).name)}</p>
                <Button onClick={undo}>{W.undo}</Button>
              </div>
            )}
            {loops ? (
              <Button tone="ink" className="sb-big sb-wide">
                {W.addToProject}
              </Button>
            ) : (
              <div className="sb-row">
                {!none && (
                  <Button
                    tone="ink"
                    className="sb-big"
                    off={!chosen}
                    onClick={() => open(chosen.id)}
                  >
                    {W.open}
                  </Button>
                )}
                {!chooser && (
                  <Button tone={none ? 'ink' : 'plain'} className="sb-big" onClick={onNew}>
                    {W.newProject}
                  </Button>
                )}
                {!chooser && !none && (
                  <button
                    type="button"
                    className="sb-btn sb-btn-plain sb-big"
                    aria-haspopup="menu"
                    disabled={!chosen}
                    onClick={(event) => setOver({ kind: 'more', anchor: event.currentTarget })}
                  >
                    {W.more}
                  </button>
                )}
              </div>
            )}
            {!loops && !chooser && (
              <div className="sb-row">
                <Button onClick={onFile}>{W.openFile}</Button>
                <Button onClick={onBringIn}>{W.bringIn}</Button>
              </div>
            )}
            {found?.usage && (
              <p>
                {fill(W.storage, gigabytes(found.usage.used), gigabytes(found.usage.quota))}{' '}
                {W.onDeviceOnly} {found.usage.kept === false && W.mayBeErased}
              </p>
            )}
            {!chooser && import.meta.env.VITE_STUDIO_BETA && (
              <div>
                <a href="/about" target="_blank" rel="noopener">
                  {W.aboutLink}
                </a>
              </div>
            )}
            {!chooser && !import.meta.env.VITE_STUDIO_BETA && (
              <div className="sb-paidrow">
                <Button>{W.signIn}</Button>
                <span>{W.signInHint}</span>
                <span className="sb-paid">{W.paid}</span>
              </div>
            )}
          </div>
        </aside>
      </div>
      {over?.kind === 'more' && chosen && (
        <Menu
          anchor={over.anchor}
          label={chosen.name}
          onClose={() => setOver((o) => (o?.kind === 'more' ? null : o))}
          items={[
            {
              text: W.renameProject,
              plain: true,
              off: elsewhere,
              hint: elsewhere ? W.openTab : undefined,
              stay: true,
              onPick: () => setOver({ kind: 'rename' }),
            },
            { text: W.duplicateTrack, plain: true, onPick: duplicate },
            {
              text: W.deleteBlock,
              plain: true,
              off: elsewhere || chosen.id === current,
              hint: elsewhere ? W.openTab : chosen.id === current ? W.openHere : undefined,
              onPick: remove,
            },
          ]}
        />
      )}
      {over?.kind === 'rename' && chosen && (
        <RenameBox
          name={chosen.name}
          onClose={() => setOver(null)}
          onDone={async (name) => {
            setOver(null);
            await session.renameProject(chosen.id, name);
            await read();
          }}
        />
      )}
    </>
  );
}
