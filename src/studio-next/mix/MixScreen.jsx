// The Mix screen: strips, the chosen track's chain or Mix help, and the way to Finish.
import { useState } from 'react';
import { W, fill } from '../mock/words.js';
import { ChainFold } from './ChainFold.jsx';
import { HelpFold } from './HelpFold.jsx';
import { applyHelp } from './help.js';
import { EFFECTS, effectsFor, newEffect } from './effects.js';
import { MasterStrip, Strip } from './Strips.jsx';
import { Menu, cx } from './ui.jsx';
import { useMoreMarks } from './useMoreMarks.js';

const effectText = (fx) => {
  const { name, usual } = EFFECTS[fx];
  return usual ? fill(W.withUsual, name, usual) : name;
};

function EffectMenu({ anchor, track, onAdd, onClose }) {
  const [typed, setTyped] = useState('');
  const wanted = typed.trim().toLowerCase();
  const item = (fx) => ({
    text: effectText(fx),
    hint: fx === 'squash' ? W.fxSquashHint : undefined,
    paid: EFFECTS[fx].paid,
    act: () => onAdd(fx),
  });
  // Auto Pitch follows one voice; Amp and Cabinet are for a guitar (effects.js).
  const offered = effectsFor(track);
  const found = wanted ? offered.filter((fx) => effectText(fx).toLowerCase().includes(wanted)) : [];
  const items = [
    ...found.map(item),
    { head: W.effectAll },
    ...offered.filter((fx) => !found.includes(fx)).map(item),
  ];
  return (
    <Menu
      anchor={anchor}
      label={fill(W.addEffectSpoken, track.name)}
      wide
      items={items}
      onClose={onClose}
    >
      <input
        type="search"
        className="sb-search"
        aria-label={W.effectSearch}
        placeholder={W.effectSearch}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        data-made-up=""
      />
      {wanted && <p className="sb-menu-head">{fill(W.effectFound, found.length)}</p>}
    </Menu>
  );
}

export function MixScreen({ studio, onFinish }) {
  const { session, base, edit, help, setHelp, meters, work, Shell } = studio;
  const [chosen, setChosen] = useState(base.tracks[0]?.id);
  const [menu, setMenu] = useState(null);
  const [adding, setAdding] = useState(null);
  const [listening, setListening] = useState(false);
  const track = session.tracks.find((t) => t.id === chosen) ?? session.tracks[0];
  useMoreMarks();

  const openMenu = (anchor, spec) => setMenu({ anchor, ...spec });

  const listen = async (corrections = {}) => {
    setListening(true);
    try {
      // Always from the person's own mix, never from an earlier proposal.
      const found = await work.run('listen', { session: base, corrections });
      const [before, after] = await Promise.all([
        work.run('loudness', { session: base }),
        work.run('loudness', { session: applyHelp(base, found.changes) }),
      ]);
      setHelp({
        found,
        changes: found.changes,
        amount: 100,
        before: false,
        corrections,
        loud: { before: before.lufs, after: after.lufs },
      });
    } catch (error) {
      studio.setTrouble(error.message);
    } finally {
      setListening(false);
    }
  };
  const keep = () => {
    const kept = applyHelp(base, help.changes, help.amount);
    edit((s) => Object.assign(s, kept));
    setHelp(null);
  };

  const change = (id) => (key, value) =>
    edit(
      (s) => {
        const t = s.tracks.find((item) => item.id === id);
        // While Mix help is showing, a drag moves the person's own setting by the same amount.
        const shown = session.tracks.find((item) => item.id === id);
        t[key] = key === 'level' ? value - (shown.level - t.level) : value;
      },
      typeof value === 'number' ? `${id}:${key}` : undefined
    );

  const overlay = adding ? (
    <EffectMenu
      anchor={adding}
      track={track}
      onClose={() => setAdding(null)}
      onAdd={(fx) => {
        edit((s) => s.tracks.find((t) => t.id === track.id).chain.push(newEffect(fx)));
        setAdding(null);
      }}
    />
  ) : (
    menu && (
      <Menu
        key={menu.label}
        anchor={menu.anchor}
        label={menu.label}
        items={menu.items.map((item) => ({
          ...item,
          act: () => {
            if (!item.keep) setMenu(null);
            item.act();
          },
        }))}
        onClose={() => setMenu(null)}
      />
    )
  );

  return (
    <Shell
      studio={studio}
      over={overlay}
      bar={{
        status: listening ? W.loading : studio.playing ? W.playing : W.ready,
      }}
    >
      <div className={cx('sb-mix', help ? 'is-help' : 'is-levels')}>
        <div className="sb-mix-head">
          <p>{W.mixLine}</p>
          <span className="sb-spacer" />
          <button
            type="button"
            aria-pressed={Boolean(help)}
            disabled={listening}
            className={cx('sb-btn sb-btn-plain', help && 'is-chosen')}
            onClick={() => (help ? setHelp(null) : listen())}
          >
            {W.mixHelp}
          </button>
          <button
            type="button"
            className={cx('sb-btn', help ? 'sb-btn-plain' : 'sb-btn-ink')}
            onClick={onFinish}
          >
            {W.finish}
          </button>
        </div>
        <div className="sb-mix-body" data-scroll="y">
          <ul className="sb-strips" aria-label={W.tracks} data-scroll="x">
            {session.tracks.map((t) => (
              <Strip
                key={t.id}
                track={t}
                chosen={!help && t.id === track.id}
                was={help ? base.tracks.find((b) => b.id === t.id)?.level : null}
                peak={studio.playing ? (meters.tracks[t.id]?.peak ?? 0) : 0}
                onChoose={() => setChosen(t.id)}
                onChange={change(t.id)}
                onToggle={(effectId, on) =>
                  edit((s) => {
                    const own = s.tracks.find((item) => item.id === t.id).chain;
                    const effect = own.find((e) => e.id === effectId);
                    if (effect) effect.on = on;
                  })
                }
              />
            ))}
            <MasterStrip
              level={session.master.level}
              was={help ? base.master.level : null}
              loud={studio.loudness}
              loudWas={help?.loud.before}
              peak={studio.playing ? meters.peak : 0}
              onChange={(level) =>
                edit((s) => {
                  s.master.level = level - (session.master.level - base.master.level);
                }, 'master')
              }
            />
            <li className="sb-moresign" aria-hidden="true" />
          </ul>
          {help ? (
            <HelpFold
              studio={studio}
              openMenu={openMenu}
              listenAgain={listen}
              onUndoAll={() => setHelp(null)}
              onKeep={keep}
            />
          ) : (
            track && (
              <ChainFold
                key={track.id}
                track={track}
                readings={studio.playing ? meters.tracks[track.id]?.readings : undefined}
                held={Boolean(meters.held)}
                edit={edit}
                openMenu={openMenu}
                onAdd={setAdding}
              />
            )
          )}
          <i className="sb-moresign" aria-hidden="true" />
        </div>
      </div>
    </Shell>
  );
}
