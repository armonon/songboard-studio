// What Mix help did, as a list that can be turned off line by line.
import { W, fill } from '../mock/words.js';
import { KINDS, KIND_WORD, changeText } from './help.js';
import { Button, Data, Fader, Switch } from './ui.jsx';

export function HelpFold({ studio, openMenu, listenAgain, onUndoAll, onKeep }) {
  const { help, setHelp, base, edit } = studio;
  const leftAlone = base.tracks.filter((t) => t.leaveAlone);
  const shown = help.changes.filter((c) => !leftAlone.some((t) => t.id === c.trackId));
  const patch = (next) => setHelp((h) => ({ ...h, ...next }));
  const chooseKind = (anchor, track) =>
    openMenu(anchor, {
      label: track.name,
      items: KINDS.map((kind) => ({
        text: KIND_WORD[kind],
        chosen: help.found.heard.find((h) => h.id === track.id)?.kind === kind,
        act: () => listenAgain({ ...help.corrections, [track.id]: kind }),
      })),
    });
  return (
    <aside className="sb-side sb-help" aria-label={W.mixHelp} data-scroll="y">
      <div className="sb-side-head">
        <h2>{fill(W.mixHelpTitle, shown.filter((c) => c.on).length)}</h2>
      </div>
      <p className="sb-help-line">{W.mixHelpLine}</p>
      <ul className="sb-changes">
        {shown.map((change) => (
          <li key={change.id}>
            <Switch
              on={change.on}
              onChange={(on) =>
                patch({
                  changes: help.changes.map((c) => (c.id === change.id ? { ...c, on } : c)),
                })
              }
            >
              {changeText(change, base)}
            </Switch>
          </li>
        ))}
      </ul>
      <p className="sb-help-line">
        {leftAlone.length > 0 && `${fill(W.helpLeft, leftAlone.map((t) => t.name).join(', '))} `}
        {W.helpLeftHow}
      </p>
      <div className="sb-leave" role="group" aria-label={W.leaveAlone}>
        <span className="sb-rowlabel">{W.leaveAlone}</span>
        {base.tracks.map((track) => (
          <Switch
            key={track.id}
            on={track.leaveAlone}
            className="sb-small"
            spoken={fill(W.leaveAloneOf, track.name)}
            onChange={(on) =>
              edit((s) => {
                s.tracks.find((t) => t.id === track.id).leaveAlone = on;
              })
            }
          >
            <Data>{track.name}</Data>
          </Switch>
        ))}
      </div>
      <div className="sb-heard">
        <p>
          <strong>{W.heard}</strong>{' '}
          {help.found.heard.map((h) => fill(W.heardAs, h.name, KIND_WORD[h.kind])).join(', ')}
        </p>
        <Button
          spoken={W.changeHeard}
          onClick={(e) => {
            const anchor = e.currentTarget;
            openMenu(anchor, {
              label: W.changeHeard,
              items: base.tracks.map((track) => ({
                text: track.name,
                made: true,
                keep: true,
                act: () => chooseKind(anchor, track),
              })),
            });
          }}
        >
          {W.change}
        </Button>
      </div>
      <Fader
        label={W.amount}
        spoken={fill(W.amountOf, W.mixHelp)}
        value={help.amount}
        step={5}
        text={fill(W.percent, help.amount)}
        onChange={(amount) => patch({ amount })}
      />
      <div className="sb-row">
        <Switch on={help.before} onChange={(before) => patch({ before })}>
          {W.hearBefore}
        </Switch>
        <Button onClick={() => listenAgain(help.corrections)}>{W.listenAgain}</Button>
      </div>
      <p className="sb-quiet">
        {W.sameLoudness} {W.listenAgainHow}
      </p>
      <div className="sb-row sb-help-actions">
        <Button onClick={onUndoAll}>{W.undoAll}</Button>
        <Button tone="ink" onClick={onKeep}>
          {W.keep}
        </Button>
      </div>
      <i className="sb-moresign" aria-hidden="true" />
    </aside>
  );
}
