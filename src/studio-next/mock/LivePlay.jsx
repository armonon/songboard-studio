// Live mixing of two songs on Play (brief E1): pictures only, for the owner to
// approve before a screen is built. One column per song, one large block per
// stem, and between the two what joins them: Line up, Match key, when a change
// lands, and Blend. Second pass, 2026-12-26.
import { W, fill } from './words.js';
import { LW } from './liveWords.js';
import { Shell, Next } from './Shell.jsx';
import { Button, Data, Icon, Meter, Notice, Tabs, Wave, cx } from './ui.jsx';

const STEMS = [
  { id: 'vox', word: W.vocals },
  { id: 'drm', word: W.drums },
  { id: 'bas', word: W.bass },
  { id: 'oth', word: W.other },
];
const SONGS = [
  { n: 1, name: 'Paper Lanterns', bpm: 92, key: 'A minor', seed: 21 },
  { n: 2, name: 'Glass Harbour', bpm: 104, key: 'G minor', seed: 57 },
  { n: 1, name: 'Slow Tide', bpm: 88, key: 'C major', seed: 83 },
];

// What each picture shows. songs: null (no song), or per song
// { load, split, playing, out: [stems], wait: { stem: 'in' | 'out' }, bar, beat, at,
//   unsteady, free, ask, more }.
const STATES = {
  empty: { songs: [null, null], status: W.nothingPlaying },
  loading: {
    songs: [{ playing: true, bar: 9, beat: 2, at: 0.14 }, { load: 40 }],
    status: W.playing,
  },
  apart: {
    songs: [
      { playing: true, bar: 17, beat: 3, at: 0.27 },
      { bar: 1, beat: 1, at: 0 },
    ],
    join: 'apart',
    status: W.playing,
  },
  'in-time': {
    songs: [
      { playing: true, bar: 33, beat: 1, at: 0.52 },
      { playing: true, bar: 9, beat: 1, at: 0.13, out: ['vox', 'bas'] },
    ],
    join: 'lined',
    blend: 18,
    tempo: [92, 92],
    status: W.playing,
  },
  blending: {
    songs: [
      { playing: true, bar: 41, beat: 3, at: 0.65, out: ['drm'], wait: { bas: 'out' } },
      { playing: true, bar: 17, beat: 3, at: 0.26, out: ['bas'], wait: { bas: 'in' } },
    ],
    join: 'lined',
    keyed: true,
    land: 'bar',
    sing: 6,
    blend: 62,
    tempo: [92, 92],
    status: W.playing,
  },
  recording: {
    songs: [
      { playing: true, bar: 45, beat: 2, at: 0.71, out: ['drm', 'vox'] },
      { playing: true, bar: 21, beat: 2, at: 0.32 },
    ],
    join: 'lined',
    keyed: true,
    blend: 74,
    tempo: [92, 92],
    recording: true,
    loud: true,
  },
  unsteady: {
    songs: [
      { playing: true, bar: 13, beat: 4, at: 0.2 },
      { bar: 1, beat: 1, at: 0, unsteady: true },
    ],
    join: 'unsteady',
    status: W.playing,
  },
  stems: {
    songs: [
      { playing: true, bar: 25, beat: 1, at: 0.39 },
      { playing: true, bar: 5, beat: 1, at: 0.06, split: 35 },
    ],
    join: 'lined',
    blend: 30,
    tempo: [92, 92],
    status: W.playing,
  },
  // Song 2 has taken over: song 1's side is free for the third song.
  'next-song': {
    songs: [
      { bar: 61, beat: 1, at: 0.97, free: true },
      { playing: true, bar: 37, beat: 2, at: 0.57 },
    ],
    join: 'lined',
    keyed: true,
    blend: 100,
    tempo: [92, 92],
    status: W.playing,
  },
  // Asked to change a song that is heard: it asks first.
  'change-ask': {
    songs: [
      { playing: true, bar: 49, beat: 3, at: 0.77, ask: true },
      { playing: true, bar: 25, beat: 3, at: 0.38 },
    ],
    join: 'lined',
    keyed: true,
    blend: 40,
    tempo: [92, 92],
    status: W.playing,
  },
  // More, open on song 2: a loop, a place to start from, tone and filter.
  more: {
    songs: [
      { playing: true, bar: 33, beat: 1, at: 0.52 },
      { playing: true, bar: 9, beat: 1, at: 0.13, more: true },
    ],
    join: 'lined',
    blend: 18,
    tempo: [92, 92],
    status: W.playing,
  },
};

function Beats({ beat }) {
  return (
    <span className="lv-beats" aria-hidden="true">
      {[1, 2, 3, 4].map((n) => (
        <span key={n} className={cx(n === beat && 'is-now')} />
      ))}
    </span>
  );
}

// A value you drag: a track and a handle. `centre` marks the middle and draws no
// fill, for a value that has two ends and no "more".
function Slide({ label, spoken, value, min = 0, max = 100, text, centre, off, className }) {
  const part = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={spoken || label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-disabled={off || undefined}
      className={cx('lv-slide', centre && 'is-centre', off && 'is-off', className)}
      style={{ '--part': part }}
    >
      {label && <span className="lv-slide-label">{label}</span>}
      {text && !off && <span className="lv-slide-value">{text}</span>}
      <span className="lv-slide-track" aria-hidden="true">
        {centre && <span className="lv-slide-mid" />}
        {!off && <span className="lv-slide-handle" />}
      </span>
    </div>
  );
}

function EmptySong({ n, waiting }) {
  return (
    <section className="lv-song is-empty" aria-label={fill(LW.songN, n)}>
      <p className="lv-song-n">{fill(LW.songN, n)}</p>
      <p className="lv-drop">{waiting ? LW.waitingSong : LW.dropSong}</p>
      <Button>{LW.chooseSong}</Button>
    </section>
  );
}

function More({ song }) {
  const of = (word) => fill(LW.ofSong, word, song.n);
  return (
    <div className="lv-more" role="group" aria-label={fill(LW.moreFor, song.n)}>
      <div className="lv-more-row">
        <span className="lv-more-name">{W.loop}</span>
        <Tabs
          spoken={of(W.loop)}
          items={[W.off, fill(W.bars, 4), fill(W.bars, 8), fill(W.bars, 16)]}
          chosen={fill(W.bars, 8)}
        />
        <Button>{LW.startHere}</Button>
        <span className="sb-quiet">
          <Data>{fill(LW.startsAt, 9)}</Data>
        </span>
      </div>
      <div className="lv-more-row is-tone">
        <Slide
          label={W.low}
          spoken={of(W.low)}
          value={-6}
          min={-24}
          max={6}
          text={fill(W.levelDb, '-6.0')}
        />
        <Slide
          label={W.mid}
          spoken={of(W.mid)}
          value={0}
          min={-24}
          max={6}
          text={fill(W.levelDb, '0.0')}
        />
        <Slide
          label={W.high}
          spoken={of(W.high)}
          value={0}
          min={-24}
          max={6}
          text={fill(W.levelDb, '0.0')}
        />
        <Slide
          label={LW.filter}
          spoken={of(LW.filter)}
          value={-30}
          min={-100}
          max={100}
          text={fill(LW.filterText, 30)}
          centre
        />
      </div>
    </div>
  );
}

function Song({ song, state, tempo, keyName, first }) {
  if (!state) return <EmptySong n={song.n} />;
  const loading = state.load != null;
  const out = state.out || [];
  const wait = state.wait || {};
  return (
    <section
      className={cx('lv-song', loading && 'is-loading')}
      aria-label={fill(LW.songNamed, song.n, song.name)}
    >
      <header className="lv-head">
        <Button
          className="sb-iconbtn lv-playbtn"
          tone={state.playing ? 'ink' : 'plain'}
          off={loading}
          spoken={fill(state.playing ? LW.pauseSong : LW.playSong, song.n)}
        >
          <Icon name={state.playing ? 'pause' : 'play'} />
        </Button>
        <div className="lv-title">
          <p className="lv-song-n">
            {fill(LW.songN, song.n)}
            {first && <span className="lv-tag">{LW.setsTempo}</span>}
          </p>
          <h2>
            <Data>{song.name}</Data>
          </h2>
        </div>
        {!loading && (
          <div className="lv-reads">
            <p className="lv-meta">
              <Data>{fill(W.loopMeta, tempo ?? song.bpm, keyName ?? song.key)}</Data>
            </p>
            <p className="lv-place">
              <Beats beat={state.beat} />
              <Data>{fill(W.position, state.bar, state.beat)}</Data>
            </p>
          </div>
        )}
      </header>
      {loading ? (
        <div className="lv-loading" role="status">
          <p className="sb-strong">{fill(LW.readingSong, state.load)}</p>
          <div className="sb-progress" aria-hidden="true">
            <span style={{ width: `${state.load}%` }} />
          </div>
          <p className="sb-quiet">{LW.findingBeat}</p>
        </div>
      ) : (
        <>
          <div className="lv-strip">
            <button type="button" className="lv-whole" aria-label={fill(LW.jumpIn, song.n)}>
              <Wave seed={song.seed} count={96} />
              <span className="lv-playhead" style={{ left: `${state.at * 100}%` }} />
            </button>
            <Button tone={state.free ? 'ink' : 'plain'} className="lv-small">
              {LW.changeSong}
            </Button>
            <button
              type="button"
              className="sb-btn sb-btn-plain lv-small"
              aria-expanded={!!state.more}
              aria-label={fill(LW.moreFor, song.n)}
            >
              {W.more}
            </button>
          </div>
          {state.free && (
            <p className="lv-free" role="status">
              {LW.freeSide}
            </p>
          )}
          {state.ask && (
            <div className="lv-ask" role="alertdialog" aria-label={fill(LW.changeAsk, song.n)}>
              <p>{fill(LW.changeAsk, song.n)}</p>
              <Button tone="ink">{LW.keepSong}</Button>
              <Button>{LW.changeAnyway}</Button>
            </div>
          )}
          {state.split != null && (
            <p className="lv-split" role="status">
              <strong>{fill(LW.splitting, song.n, state.split)}</strong>
              <span>{LW.splittingHow}</span>
            </p>
          )}
          {state.more && <More song={song} />}
          <ul className="lv-stems" aria-label={fill(LW.songN, song.n)}>
            {STEMS.map((stem, i) => {
              const notReady = state.split != null;
              const off = out.includes(stem.id);
              const waits = wait[stem.id];
              return (
                <li key={stem.id} className={`stem-${stem.id}`}>
                  <button
                    type="button"
                    aria-pressed={!off}
                    disabled={notReady}
                    aria-label={fill(LW.stemOf, stem.word, song.n)}
                    className={cx(
                      'sb-playtile',
                      'lv-stem',
                      off && 'is-out',
                      notReady && 'is-wait',
                      waits && 'is-landing'
                    )}
                  >
                    <span className="sb-playtile-name">{stem.word}</span>
                    <span className="sb-playtile-wave" aria-hidden="true">
                      {!notReady && <Wave seed={song.seed + i * 7 + state.bar} count={18} />}
                      {!notReady && <span className="lv-now" />}
                    </span>
                    <span className="sb-playtile-state">
                      {notReady
                        ? LW.stemNotReady
                        : waits === 'out'
                          ? LW.outNextBar
                          : waits === 'in'
                            ? LW.inNextBar
                            : off
                              ? W.trackOut
                              : W.trackIn}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

// Between the two songs: are they in time, are they in key, the one press for each,
// and when a stem change lands. The black button is the next thing to do.
function Join({ kind, keyed, off, land = 'now', sing }) {
  const lined = kind === 'lined';
  const unsteady = kind === 'unsteady';
  return (
    <section className="lv-join" aria-label={LW.lineUp}>
      <div className="lv-joinpart">
        <p className={cx('lv-read', lined && 'is-good')}>
          {off ? LW.lineUp : lined ? LW.linedUp : unsteady ? LW.noLineUp : fill(LW.fasterBy, 2, 12)}
        </p>
        {kind === 'apart' && <p className="sb-quiet">{fill(LW.lineUpHow, 2, 1)}</p>}
        {!lined && (
          <Button tone={kind === 'apart' ? 'ink' : 'plain'} off={off || unsteady} wide>
            {LW.lineUp}
          </Button>
        )}
        {lined && (
          <button type="button" className="lv-again">
            {LW.lineUp}
          </button>
        )}
      </div>
      <div className="lv-joinpart">
        <p className={cx('lv-read', keyed && 'is-good')}>
          {off ? LW.matchKey : keyed ? LW.keysMatch : fill(LW.keysApart, 'A minor', 'G minor')}
        </p>
        {keyed && <p className="sb-quiet">{fill(LW.keyHigher, 2, 2)}</p>}
        {keyed ? (
          <button type="button" className="lv-again">
            {LW.backToKey}
          </button>
        ) : (
          <Button tone={lined ? 'ink' : 'plain'} off={off} wide>
            {LW.matchKey}
          </Button>
        )}
      </div>
      {!off && !unsteady && kind !== 'apart' && (
        <div className="lv-joinpart">
          <p className="lv-read">{LW.changesLand}</p>
          <Tabs
            spoken={LW.changesLand}
            items={[W.now, LW.onNextBar]}
            chosen={land === 'bar' ? LW.onNextBar : W.now}
            className="lv-land"
          />
          <Button wide spoken={`${LW.swapBass}. ${fill(LW.swapBassHow, 1, 2)}`}>
            {LW.swapBass}
          </Button>
          {sing && (
            <p className="lv-warn" role="status">
              {fill(LW.bothSing, sing)}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// offs: which of the three cannot act yet: [level 1, blend, level 2].
function Levels({ blend = 0, offs = [false, false, false] }) {
  return (
    <div className="lv-levels">
      <Slide
        label={W.level}
        spoken={fill(W.levelOf, fill(LW.songN, 1))}
        value={80}
        text={fill(W.levelDb, '0.0')}
        off={offs[0]}
      />
      <div className="lv-blend">
        <span className="lv-blend-end">{fill(LW.songN, 1)}</span>
        <Slide
          label={LW.blend}
          spoken={LW.blendSpoken}
          value={blend}
          text={fill(LW.blendText, 100 - blend, blend)}
          centre
          off={offs[1]}
        />
        <span className="lv-blend-end">{fill(LW.songN, 2)}</span>
      </div>
      <Slide
        label={W.level}
        spoken={fill(W.levelOf, fill(LW.songN, 2))}
        value={80}
        text={fill(W.levelDb, '0.0')}
        off={offs[2]}
      />
    </div>
  );
}

// On the bar: the level of everything together, and Record.
function BarEnd({ recording, off, loud, silent }) {
  return (
    <>
      <div className={cx('lv-out', loud && 'is-over')}>
        <span>{loud ? W.tooLoud : W.masterLevel}</span>
        <Meter
          spoken={W.masterLevel}
          value={silent ? 0 : loud ? 1 : 0.62}
          hold={silent ? 0 : loud ? 1 : 0.74}
          over={loud}
          upright={false}
        />
      </div>
      <Button tone="record" off={off} className={cx('sb-record', recording && 'is-recording')}>
        <span className="sb-dot" aria-hidden="true" />
        <span>{recording ? W.stopRecording : W.record}</span>
      </Button>
    </>
  );
}

export function LivePlay({ state = 'in-time' }) {
  const s = STATES[state];
  const none = !s.songs[0] && !s.songs[1];
  const both = s.songs[0] && s.songs[1] && s.songs[1].load == null;
  const notice =
    s.join === 'unsteady' ? (
      <Notice tone="caution">
        <strong>{fill(LW.unsteady, 2)}</strong> {LW.unsteadyHow}
      </Notice>
    ) : null;
  return (
    <Shell
      mode={W.modePlay}
      place={null}
      notice={notice}
      keyName={none ? null : SONGS[0].key}
      bar={{
        transport: 'none',
        edits: !none,
        status: s.recording ? LW.recordingSet : s.status,
        line: s.recording ? fill(LW.movesSoFar, 14) : none ? LW.emptyHow : undefined,
        next: <BarEnd recording={s.recording} off={!both} loud={s.loud} silent={none} />,
      }}
    >
      <div className="sb-page lv-page">
        <p className="sb-mode-line">{LW.liveLine}</p>
        <div className="lv-songs">
          <Song song={SONGS[0]} state={s.songs[0]} first={!none} />
          {none ? (
            <section className="lv-join is-start">
              <Button tone="ink" wide>
                {LW.demoSongs}
              </Button>
            </section>
          ) : (
            <Join kind={s.join} keyed={s.keyed} off={!both} land={s.land} sing={s.sing} />
          )}
          <Song
            song={SONGS[1]}
            state={s.songs[1]}
            tempo={s.tempo?.[1]}
            keyName={s.keyed ? SONGS[0].key : undefined}
          />
        </div>
        <Levels blend={s.blend} offs={[none, !both, !both]} />
      </div>
    </Shell>
  );
}

// After the set: what was kept, and the way on.
const SET_ROWS = [
  ['vox', [[0, 0.62]]],
  [
    'drm',
    [
      [0, 0.4],
      [0.48, 0.55],
    ],
  ],
  ['bas', [[0, 0.7]]],
  ['oth', [[0, 0.74]]],
  ['vox', [[0.5, 1]]],
  ['drm', [[0.36, 1]]],
  ['bas', [[0.58, 1]]],
  ['oth', [[0.42, 1]]],
];

export function LiveAfter() {
  return (
    <Shell
      mode={W.modePlay}
      place={null}
      keyName={SONGS[0].key}
      bar={{
        transport: 'none',
        status: W.ready,
        next: <Next>{LW.openInArrange}</Next>,
      }}
    >
      <div className="sb-page lv-page lv-after">
        <div className="lv-kept">
          <h1>{LW.setKept}</h1>
          <p>
            <Data>{fill(LW.setKeptHow, 23, 64)}</Data>
          </p>
          <div className="lv-setrows" role="img" aria-label={LW.setPicture}>
            {SET_ROWS.map(([stem, blocks], row) => (
              <div key={row} className={`lv-setrow stem-${stem}`}>
                {blocks.map(([from, to]) => (
                  <span
                    key={from}
                    style={{ left: `${from * 100}%`, width: `${(to - from) * 100}%` }}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="sb-row">
            <Button>{LW.playSetBack}</Button>
            <Button>{LW.newSet}</Button>
          </div>
        </div>
      </div>
    </Shell>
  );
}
