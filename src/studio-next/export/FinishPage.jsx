// Finish: how loud, a few things worth checking, then the export.
import { useEffect, useRef, useState } from 'react';
import { W, fill } from '../shell/words.js';
import { minus, oneDecimal } from '../mix/format.js';
import { Button, Caret, Choice, Data, Icon, Menu, Stack, Switch, Tabs, cx } from '../mix/ui.jsx';
import { useMoreMarks } from '../mix/useMoreMarks.js';
import { CEILING_DB, TARGETS } from './loudness.js';

const PICKS = [
  { id: 'streaming', title: W.forStreaming, hint: W.forStreamingHint },
  { id: 'apple', title: W.forApple, hint: W.forAppleHint },
  { id: 'loud', title: W.forLoud, hint: W.forLoudHint },
  { id: 'asIs', title: W.asItIs, hint: W.asItIsHint },
];

function Pick({ title, hint, cost, chosen, value, onChoose }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      className={cx('sb-pick', chosen && 'is-chosen')}
      onClick={onChoose}
    >
      <span className="sb-dot" aria-hidden="true" />
      <span className="sb-pick-words">
        <strong>{title}</strong>
        {hint && <small>{hint}</small>}
        {cost && <small>{cost}</small>}
      </span>
      {value && <Data className="sb-pick-value">{value}</Data>}
    </button>
  );
}

const lufsText = (v) => (v == null || v < -99 ? '−' : minus(oneDecimal(v)));
/** Where a loudness sits on the bar, -24 to -9. */
const along = (v) => `${Math.max(0, Math.min(1, (v + 24) / 15)) * 100}%`;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function download({ name, bytes }) {
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function FinishPage({ studio, onBack }) {
  const { base, edit, work, setMaster, Shell } = studio;
  const [pick, setPick] = useState('streaming');
  const [ending, setEnding] = useState('cut');
  const [state, setState] = useState(null); // what the last run of Finish found
  const [before, setBefore] = useState(false);
  const [compared, setCompared] = useState(false);
  const [what, setWhat] = useState('song');
  const [withEffects, setWithEffects] = useState(true);
  const [withMaster, setWithMaster] = useState(false);
  const [withProject, setWithProject] = useState(false);
  const [bits, setBits] = useState(24);
  const [format, setFormat] = useState('wav');
  const [kbps, setKbps] = useState(320);
  const [more, setMore] = useState(false);
  const [menu, setMenu] = useState(null);
  const [progress, setProgress] = useState(null);
  const [done, setDone] = useState(null);
  const latest = useRef(0);
  const busy = progress != null;
  const target = TARGETS[pick];
  useMoreMarks();

  // Titles and names change nothing in the sound, so typing does not render the song again.
  const sound = JSON.stringify([base.tracks, base.master, base.tempo, target, ending]);
  useEffect(() => {
    latest.current += 1;
    const mine = latest.current;
    work.run('finish', { session: base, target, ending }).then(
      (result) => mine === latest.current && setState({ ...result, sound }),
      (error) => studio.setTrouble(error.message)
    );
  }, [sound, work]); // eslint-disable-line react-hooks/exhaustive-deps

  // Playback goes through the same Finish settings the export uses. Once the two have been
  // compared, "after" is turned down to the loudness of "before".
  const current = state?.sound === sound ? state : null;
  useEffect(() => {
    setMaster({
      finish: current?.finish ?? null,
      before,
      monitorDb: compared && !before && current ? current.now - current.after : 0,
    });
  }, [current, before, compared, setMaster]);
  useEffect(() => () => setMaster({ finish: null, monitorDb: 0, before: false }), [setMaster]);

  const run = async () => {
    setDone(null);
    setProgress(0);
    studio.stop();
    try {
      const result = await work.run(
        'export',
        {
          session: base,
          options: {
            what,
            target,
            format,
            bits: depth,
            kbps,
            withEffects,
            withMaster,
            withProject,
            ending,
          },
        },
        (part) => setProgress(Math.round(part * 100))
      );
      download(result);
      const detail = format === 'mp3' ? fill(W.mp3Quality, kbps) : fill(W.bit, depth);
      setDone({ ...result, bytes: undefined, type: W[format], detail });
    } catch (error) {
      studio.setTrouble(error.message);
    }
    setProgress(null);
  };
  const cancel = () => {
    work.stop();
    setProgress(null);
  };

  // Each type holds its own depths: FLAC 16 or 24, WAV 24 or 32. The other choice means 24.
  const depth = bits === (format === 'flac' ? 32 : 16) ? 24 : bits;
  const openList = (anchor, label, values, chosen, text, choose) =>
    setMenu({
      anchor,
      label,
      items: values.map((n) => ({
        text: fill(text, n),
        chosen: chosen === n,
        act: () => {
          choose(n);
          setMenu(null);
        },
      })),
    });
  const openDepth = (anchor) => {
    const values = format === 'flac' ? [16, 24] : [24, 32];
    openList(anchor, fill(W.bitDepth, fill(W.bit, depth)), values, depth, W.bit, setBits);
  };
  const openQuality = (anchor) => {
    const values = [128, 192, 256, 320];
    openList(anchor, fill(W.mp3Quality, kbps), values, kbps, W.mp3Quality, setKbps);
  };

  const tag = (key, value) =>
    edit((s) => {
      s[key] = value;
    }, key);
  const stems = base.tracks.map((t) => t.stem);
  const push = Math.round(state?.pushDb ?? 0);
  const checks = current?.checks;
  // Nothing to export from a song that makes no sound.
  const silent = current && current.now < -99;

  return (
    <Shell
      studio={studio}
      over={menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      bar={{
        transport: 'listen',
        status: busy
          ? fill(W.exporting, progress)
          : done
            ? W.exported
            : current
              ? W.ready
              : W.loading,
        line: busy ? W.exportingHint : done ? undefined : W.exportWhere,
        progress: busy ? progress : undefined,
        next: busy ? (
          <Button tone="bar" className="sb-next" onClick={cancel}>
            {W.cancel}
          </Button>
        ) : done ? (
          <Button tone="bar" className="sb-next" onClick={() => setDone(null)}>
            {W.exportAgain}
          </Button>
        ) : (
          <Button tone="next" className="sb-next" off={!current || silent} onClick={run}>
            {W.exportButton}
          </Button>
        ),
      }}
    >
      <div
        className={cx('sb-page sb-finish', done ? 'is-done' : busy ? 'is-exporting' : 'is-ready')}
      >
        <div className="sb-pagehead">
          <Button tone="clear" className="sb-back" onClick={onBack}>
            <Icon name="back" />
            <span>{fill(W.backTo, W.placeMix)}</span>
          </Button>
          <div className="sb-pagehead-words">
            <h1>{W.finish}</h1>
            <p>{W.finishLine}</p>
          </div>
        </div>
        {done ? (
          <div className="sb-done">
            <Stack stems={stems} className="sb-cover" />
            <div className="sb-done-words">
              <p className="sb-hint-title">{fill(W.exportedWhere, done.name)}</p>
              <p className="sb-poster">
                <strong>{lufsText(done.report.lufs)}</strong> <span>{W.lufs}</span>
              </p>
              <p>
                {fill(
                  W.exportedWhat,
                  clock(done.report.seconds),
                  done.type,
                  fill(W.khz, studio.sampleRate / 1000),
                  done.detail
                )}{' '}
                {done.report.truePeakDb != null &&
                  fill(W.peaksUnder, minus(Math.ceil(done.report.truePeakDb * 10) / 10))}
              </p>
              {done.turnedDown?.length > 0 && (
                <p>
                  {done.zip
                    ? fill(
                        W.mp3TurnedDownEach,
                        done.turnedDown
                          .map((f) => `${f.name} ${fill(W.levelDb, oneDecimal(f.db))}`)
                          .join(', ')
                      )
                    : fill(W.mp3TurnedDown, oneDecimal(done.turnedDown[0].db))}
                </p>
              )}
              <p>{W.exportingHint}</p>
            </div>
          </div>
        ) : (
          <div className="sb-finish-cols" data-scroll="y">
            <section aria-label={W.loudnessFor}>
              <h2>{W.loudnessFor}</h2>
              <p className="sb-poster">
                <strong>{target == null ? lufsText(state?.now) : minus(target)}</strong>{' '}
                <span>{W.lufs}</span>
              </p>
              <div role="radiogroup" aria-label={W.loudnessFor} className="sb-picks">
                {PICKS.map((p) => (
                  <Pick
                    key={p.id}
                    title={p.title}
                    hint={p.hint}
                    // The picture's line says "about 5 dB": shown only when that is what it is.
                    cost={p.id === 'loud' && pick === 'loud' && push === 5 ? W.forLoudCost : null}
                    value={TARGETS[p.id] == null ? null : minus(TARGETS[p.id])}
                    chosen={pick === p.id}
                    onChoose={() => setPick(p.id)}
                  />
                ))}
              </div>
              {current && (
                <>
                  <div className="sb-loudbar" aria-hidden="true">
                    <span className="sb-loud-now" style={{ width: along(current.now) }} />
                    <span className="sb-loud-mark is-now" style={{ left: along(current.now) }}>
                      {W.now}
                    </span>
                    <span className="sb-loud-mark is-after" style={{ left: along(current.after) }}>
                      {W.after}
                    </span>
                    <span className="sb-loud-ticks">
                      <span style={{ left: '0%' }}>−24</span>
                      <span style={{ left: along(-14) }}>−14</span>
                      <span style={{ left: '100%' }}>−9</span>
                    </span>
                  </div>
                  <p>
                    {fill(W.nowAfter, lufsText(current.now), lufsText(current.after))}{' '}
                    {current.finish && fill(W.peaksUnder, minus(CEILING_DB))}
                  </p>
                </>
              )}
              <Switch
                on={before}
                off={busy || target == null}
                onChange={(v) => {
                  setBefore(v);
                  setCompared(true);
                }}
              >
                {W.hearBefore}
              </Switch>
              <p className="sb-quiet">{W.sameLoudness}</p>
            </section>
            <section aria-label={W.beforeExport}>
              <h2>{W.beforeExport}</h2>
              {checks && (
                <ul className="sb-checks">
                  {[
                    ['start', W.checkStart],
                    ['loud', W.checkLoud],
                    ['files', W.checkFiles],
                    ['end', W.checkEnd],
                  ].map(([id, text]) => {
                    // The last line is only there when the end needs looking at, or was fixed.
                    if (id === 'end' && checks.end && ending === 'cut') return null;
                    const ok = checks[id];
                    return (
                      <li key={id} className={ok ? undefined : 'is-fix'}>
                        <span className={cx('sb-check', ok && 'is-ok')}>
                          {ok ? W.checkOk : W.checkFix}
                        </span>
                        <span>
                          {id !== 'end'
                            ? text
                            : ending === 'ring'
                              ? W.ringOut
                              : ending === 'fade'
                                ? fill(W.fadeOut, 2)
                                : text}
                        </span>
                        {id === 'end' && !ok && (
                          <div className="sb-row">
                            <Button off={busy} onClick={() => setEnding('ring')}>
                              {W.ringOut}
                            </Button>
                            <Button off={busy} onClick={() => setEnding('fade')}>
                              {fill(W.fadeOut, 2)}
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            <section aria-label={W.exportTitle}>
              <h2>{W.exportTitle}</h2>
              <div className="sb-tags">
                <button type="button" className="sb-coverbtn" disabled aria-label={W.choosePicture}>
                  <Stack stems={stems} className="sb-cover" />
                </button>
                <label className="sb-field">
                  <span>{W.exportTitleField}</span>
                  <input
                    type="text"
                    value={base.title}
                    data-made-up=""
                    disabled={busy}
                    onChange={(e) => tag('title', e.target.value)}
                  />
                </label>
                <label className="sb-field">
                  <span>{W.exportArtist}</span>
                  <input
                    type="text"
                    value={base.artist}
                    data-made-up=""
                    disabled={busy}
                    onChange={(e) => tag('artist', e.target.value)}
                  />
                </label>
              </div>
              <div role="radiogroup" aria-label={W.exportWhat} className="sb-picks is-tight">
                {[
                  ['song', W.exportSong],
                  ['stems', W.exportStems],
                  ['tracks', W.exportTracks],
                ].map(([id, title]) => (
                  <Pick key={id} title={title} chosen={what === id} onChoose={() => setWhat(id)} />
                ))}
              </div>
              {what !== 'song' && (
                <div className="sb-row">
                  <Switch on={withEffects} off={busy} onChange={setWithEffects}>
                    {W.withEffects}
                  </Switch>
                  <Switch on={withMaster} off={busy} onChange={setWithMaster}>
                    {W.withMaster}
                  </Switch>
                </div>
              )}
              <Choice off>{fill(W.exportRange, W.wholeSong)}</Choice>
              <div className="sb-row">
                <span className="sb-rowlabel">{W.fileType}</span>
                <Tabs
                  spoken={W.fileType}
                  chosen={format}
                  onChoose={setFormat}
                  items={[
                    { text: W.wav, value: 'wav' },
                    { text: W.flac, value: 'flac', off: busy },
                    // MP3 has no rate above 48 kHz.
                    { text: W.mp3, value: 'mp3', off: busy || studio.sampleRate > 48000 },
                  ]}
                />
                <button
                  type="button"
                  className="sb-btn sb-btn-clear sb-fxmore"
                  aria-expanded={more}
                  aria-label={fill(W.moreOf, W.fileType)}
                  onClick={() => setMore((v) => !v)}
                >
                  {W.more}
                  <Caret />
                </button>
              </div>
              {more && (
                <div className="sb-row">
                  <Choice off>{fill(W.sampleRate, fill(W.khz, studio.sampleRate / 1000))}</Choice>
                  {format === 'mp3' ? (
                    <Choice off={busy} onClick={(e) => openQuality(e.currentTarget)}>
                      {fill(W.mp3Quality, kbps)}
                    </Choice>
                  ) : (
                    <Choice off={busy} onClick={(e) => openDepth(e.currentTarget)}>
                      {fill(W.bitDepth, fill(W.bit, depth))}
                    </Choice>
                  )}
                </div>
              )}
              {!import.meta.env.VITE_STUDIO_BETA && (
                <Switch className="sb-wide" on={withProject} off={busy} onChange={setWithProject}>
                  {W.projectFile}
                </Switch>
              )}
              <div className="sb-paidrow">
                <Switch off spoken={fill(W.paidNamed, W.keepOnline)}>
                  {W.keepOnline}
                </Switch>
                <span className="sb-paid">{W.paid}</span>
              </div>
            </section>
            <i className="sb-moresign" aria-hidden="true" />
          </div>
        )}
      </div>
    </Shell>
  );
}
