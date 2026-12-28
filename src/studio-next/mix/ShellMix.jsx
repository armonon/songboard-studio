// Mix inside the app: the shell's project as the mix, its history for Undo, its frame around
// the screens, and the song as arranged as the sound.
import { useCallback, useMemo, useRef, useState } from 'react';
import './mix.css';
import { ActionBar, Header, TabStrip } from '../shell/Frame.jsx';
import { W } from '../shell/words.js';
import { useArrangedSound } from '../timeline/useArrangedSound.js';
import { MixApp } from './App.jsx';
import { RATE, barPosition } from './format.js';
import { fromMix, toMix } from './shellProject.js';

/** The screens ask for a Shell; this one is the app's frame. */
function frame(app) {
  return function AppShell({ studio, bar, over, children }) {
    const { header, host, notice, overlay } = app.current;
    const { transport = 'full', status, line, progress, next } = bar;
    return (
      <div className="sb">
        <div className="sb-frame" inert={over || overlay ? '' : undefined}>
          <Header place="mix" {...header} />
          {notice}
          {studio.trouble && (
            <div role="alert" className="sb-notice sb-notice-trouble">
              <p data-made-up="">{studio.trouble}</p>
            </div>
          )}
          <main className="sb-main">{children}</main>
          <ActionBar
            transport={transport}
            status={status}
            line={line}
            progress={progress}
            position={barPosition(studio.frame, studio.sampleRate, studio.base.tempo)}
            playing={studio.playing}
            onPlay={studio.playing ? studio.stop : studio.play}
            onStart={studio.toStart}
            loop={studio.loop}
            onLoop={studio.setLoop}
            canUndo={studio.canUndo}
            canRedo={studio.canRedo}
            onUndo={studio.undo}
            onRedo={studio.redo}
            countIn={W.countInOff}
            next={next}
          />
          <TabStrip place="mix" host={host} />
        </div>
        {over}
        {overlay}
      </div>
    );
  };
}

export function ShellMix({ doc, session, history, header, host, notice, overlay, page, onPage }) {
  const app = useRef(null);
  app.current = { header, host, notice, overlay };
  const [Shell] = useState(() => frame(app));
  const { sources, failed } = useArrangedSound(doc);

  const now = useMemo(() => toMix(doc), [doc]);
  const edit = useCallback(
    (change, key) =>
      session.commit(
        (current) => {
          const before = toMix(current);
          const after = structuredClone(before);
          change(after);
          return fromMix(current, before, after);
        },
        key ? `mix:${key}` : null
      ),
    [session]
  );
  const store = useMemo(
    () => ({
      now,
      edit,
      undo: session.undo,
      redo: session.redo,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
    }),
    [now, edit, session, history]
  );

  if (!sources) {
    return (
      <div className="sb">
        <div className="sb-frame">
          <Header place="mix" {...header} />
          <main className="sb-main">
            <div className="sb-notbuilt">
              <p>{failed ? W.soundFailed : W.loading}</p>
            </div>
          </main>
          <ActionBar
            transport="history"
            status={failed ? W.soundFailed : W.loading}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onUndo={session.undo}
            onRedo={session.redo}
          />
          <TabStrip place="mix" host={host} />
        </div>
        {overlay}
      </div>
    );
  }
  return (
    <MixApp
      store={store}
      sources={sources}
      sampleRate={RATE}
      looped={doc.make.loop}
      Shell={Shell}
      page={page}
      onPage={onPage}
    />
  );
}
