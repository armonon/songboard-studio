// Bring in a song, as the approved picture draws it: files in, each given a stem, tempo and key
// shown as guesses, then a new project. Nothing leaves this device.
import { useEffect, useRef, useState } from 'react';
import { ActionBar, Header } from './Frame.jsx';
import { guess, isAudioFile, keyText, readAudioFile } from './audioFiles.js';
import { Button, Choice, Data, Icon, Menu, Switch } from './ui.jsx';
import { W, fill } from './words.js';

export const STEM_WORDS = { vox: W.vocals, drm: W.drums, bas: W.bass, oth: W.other };

export function FileButton({ onFiles, children, tone, accept = 'audio/*', multiple = true }) {
  const input = useRef(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        onChange={(event) => {
          const files = [...event.target.files];
          event.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      <Button tone={tone} onClick={() => input.current.click()}>
        {children}
      </Button>
    </>
  );
}

/** The tempos one press away from a guess, lowest first; only those a project can have. */
export function tempoChoices(found) {
  if (!found?.bpm) return [];
  const all = [
    [found.bpm, W.guessedTempo],
    [Math.round(found.bpm / 2), W.halfTempo],
    [found.bpm * 2, W.doubleTempo],
    [found.bpm2, W.otherTempo],
  ];
  return all
    .filter(([bpm], i) => bpm >= 40 && bpm <= 240 && all.findIndex(([b]) => b === bpm) === i)
    .sort(([a], [b]) => a - b)
    .map(([bpm, words]) => ({ bpm, text: fill(words, bpm) }));
}

export const keyWords = (tonic, mode) =>
  `${keyText(tonic)} ${(mode === 'major' ? W.major : W.minor).toLowerCase()}`;

/** `dropped`: files that came in before the page opened. `onMake(files, guess)`. */
export function BringIn({
  host,
  dropped,
  onTaken,
  onBack,
  onMake,
  overlay,
  read = readAudioFile,
  look = guess,
}) {
  const [files, setFiles] = useState([]);
  const [found, setFound] = useState(null);
  const [tempo, setTempo] = useState(null); // the one pressed; null: the guess
  const [failed, setFailed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(null);
  const next = useRef(0);
  const added = useRef([]);
  const queue = useRef(Promise.resolve());

  const add = (list) => {
    setBusy(true);
    queue.current = queue.current.then(async () => {
      setFailed(null);
      for (const file of list) {
        const got = isAudioFile(file) ? await read(file) : null;
        if (!got) setFailed(file.name);
        else added.current = [...added.current, { ...got, id: (next.current += 1) }];
      }
      setFiles(added.current);
      // A turn for the list to be drawn before the listening, which holds the page.
      await new Promise((done) => setTimeout(done, 30));
      setFound(added.current.length ? await look(added.current) : null);
      setTempo(null);
      setBusy(false);
    });
  };
  useEffect(() => {
    if (!dropped?.length) return;
    onTaken();
    add(dropped);
    // Once per drop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped]);

  const setStem = (id, stem) => {
    added.current = added.current.map((f) => (f.id === id ? { ...f, stem } : f));
    setFiles(added.current);
    setBusy(true);
    queue.current = queue.current.then(async () => {
      setFound(await look(added.current));
      setTempo(null);
      setBusy(false);
    });
  };
  const bpm = tempo ?? found?.bpm;
  const line = bpm
    ? found.tonic == null
      ? `${bpm} ${W.bpm}`
      : fill(W.found, bpm, keyWords(found.tonic, found.mode))
    : undefined;
  const make = async () => {
    setBusy(true);
    await onMake(files, found && { ...found, bpm });
  };

  return (
    <div className="sb">
      <div className="sb-frame" inert={overlay || menu ? '' : undefined}>
        <Header fresh host={host} />
        <main className="sb-main">
          <div className="sb-page sb-bring">
            <div className="sb-pagehead">
              <Button tone="clear" className="sb-back" onClick={onBack}>
                <Icon name="back" />
                <span>{W.back}</span>
              </Button>
              <div className="sb-pagehead-words">
                <h1>{W.bringIn}</h1>
                <p>{W.bringLine}</p>
              </div>
            </div>
            <div className="sb-bring-cols" data-scroll="y">
              <ol className="sb-bigsteps">
                <li>{W.bringStep1}</li>
                <li>
                  {W.bringStep2}
                  <div className="sb-drop">
                    <p>{W.dropHere}</p>
                    <FileButton tone={files.length ? 'plain' : 'ink'} onFiles={add}>
                      {W.chooseFiles}
                    </FileButton>
                  </div>
                </li>
                <li>{W.bringStep3}</li>
              </ol>
              <section
                className={`sb-card sb-bring-files${files.length ? '' : ' is-empty'}`}
                aria-label={W.bringStep3}
              >
                <h2>{files.length ? W.bringStep3 : W.noFilesYet}</h2>
                {!files.length && <p>{W.bringEmptyHow}</p>}
                {failed && (
                  <p role="alert" className="sb-warn">
                    <Data>{failed}</Data> {W.fileFailed}
                  </p>
                )}
                <ul>
                  {files.map((item) => (
                    <li key={item.id} className={`stem-${item.stem}`}>
                      <span className="sb-chip" aria-hidden="true" />
                      <Data className="sb-file">{item.name}</Data>
                      <Choice
                        spoken={fill(W.fileStem, item.name)}
                        onOpen={(anchor) => setMenu({ anchor, item })}
                      >
                        {STEM_WORDS[item.stem]}
                      </Choice>
                    </li>
                  ))}
                </ul>
                {line && <p className="sb-strong">{line}</p>}
                {line && (
                  <>
                    <div className="sb-tempos" role="group" aria-label={W.tempoChoice}>
                      {tempoChoices(found).map((c) => (
                        <Switch key={c.bpm} on={c.bpm === bpm} onChange={() => setTempo(c.bpm)}>
                          {c.text}
                        </Switch>
                      ))}
                    </div>
                    <p>{W.tempoIsGuess}</p>
                    <p>{W.foundHint}</p>
                  </>
                )}
              </section>
              <i className="sb-moresign" aria-hidden="true" />
            </div>
          </div>
        </main>
        <ActionBar
          transport="none"
          status={busy ? W.loading : files.length ? fill(W.filesFound, files.length) : W.noFilesYet}
          line={busy ? undefined : line}
          next={
            <Button tone="next" className="sb-next" off={busy || !files.length} onClick={make}>
              {W.makeProject}
            </Button>
          }
        />
      </div>
      {menu && (
        <Menu
          anchor={menu.anchor}
          label={fill(W.fileStem, menu.item.name)}
          onClose={() => setMenu(null)}
          items={Object.entries(STEM_WORDS).map(([stem, text]) => ({
            text,
            stem,
            chosen: menu.item.stem === stem,
            onPick: () => setStem(menu.item.id, stem),
          }))}
        />
      )}
      {overlay}
    </div>
  );
}
