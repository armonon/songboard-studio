// Play and Arrange in the Blocks look. They are the two screens the app
// already has; these pictures fix their shape here (where a block's edit
// handles are, how a pattern repeats) and change none of the existing code.
import { W, fill } from './words.js';
import { project, sections, tracks } from './data.js';
import { Shell } from './Shell.jsx';
import { Button, Choice, Data, Switch, Wave, cx } from './ui.jsx';

const BARS = project.bars;
const at = (bar) => `${((bar - 1) / BARS) * 100}%`;
const span = (from, to) => `${((to - from) / BARS) * 100}%`;

function Sections({ now, next, pressable }) {
  return (
    <div className="sb-sections" role="group" aria-label={W.sections}>
      {sections.map((item, i) => {
        const Tag = pressable ? 'button' : 'div';
        return (
          <Tag
            key={item.from}
            type={pressable ? 'button' : undefined}
            aria-label={
              pressable ? fill(W.playSection, item.name, item.from, item.to - 1) : undefined
            }
            className={cx('sb-section', i === now && 'is-now', i === next && 'is-next')}
            style={{ left: at(item.from), width: span(item.from, item.to) }}
          >
            <span>{item.name}</span>
            {i === now && <small>{W.playNow}</small>}
            {i === next && <small>{W.playNext}</small>}
          </Tag>
        );
      })}
    </div>
  );
}

// Play: the song runs, and each track is one large tile to bring in or out.
// The tile floods with the track's colour while the track sounds.
export function PlayMode({ over }) {
  const out = ['keys'];
  return (
    <Shell
      mode={W.modePlay}
      place={null}
      bar={{
        transport: 'listen',
        status: W.playing,
        playing: true,
        position: '6.2',
        loop: true,
        linePhone: fill(W.nextSection, W.sectionChorus),
      }}
      over={over}
    >
      <div className="sb-page sb-playmode">
        <p className="sb-mode-line">{W.playLine}</p>
        <div className="sb-sections-wrap">
          <Sections now={1} next={2} pressable />
        </div>
        <ul className="sb-playtiles" aria-label={W.tracks}>
          {tracks.map((track) => {
            const off = out.includes(track.id);
            return (
              <li key={track.id} className={`stem-${track.stem}`}>
                <button
                  type="button"
                  aria-pressed={!off}
                  aria-label={fill(W.trackInOut, track.name)}
                  className={cx('sb-playtile', off && 'is-out')}
                >
                  <span className="sb-playtile-name">
                    <Data>{track.name}</Data>
                  </span>
                  <span className="sb-playtile-wave" aria-hidden="true">
                    <Wave seed={track.blocks[0].seed} count={36} />
                  </span>
                  <span className="sb-playtile-state">{off ? W.trackOut : W.trackIn}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Shell>
  );
}

// Arrange: the whole song as blocks. The chosen block shows where its handles
// are: an end to trim, a top corner to fade, a round handle to repeat.
export function ArrangeMode({ over }) {
  const chosen = { track: 'vocal', from: 9 };
  return (
    <Shell
      mode={W.modeArrange}
      place={null}
      bar={{ transport: 'listen', edits: true, status: W.ready, position: '7.1' }}
      over={over}
    >
      <div className="sb-page sb-arrange">
        <div className="sb-arrange-tools" data-edits="">
          <p className="sb-strong">
            <Data>{fill(W.blockOf, tracks[0].name, 9, 12)}</Data>
          </p>
          <Button>{W.splitHere}</Button>
          <Button>{W.duplicateBlock}</Button>
          <Button>{W.repeatBlock}</Button>
          <Button className="sb-only-phone">{W.fade}</Button>
          <Button>{W.deleteBlock}</Button>
          <span className="sb-spacer" />
          <Choice>{fill(W.snapTo, W.oneBar)}</Choice>
        </div>
        <section className="sb-tracks sb-arrange-tracks" aria-label={W.tracks} data-scroll="list">
          <div className="sb-lanes">
            <div className="sb-sections-wrap is-lane">
              <Sections />
            </div>
            <div className="sb-ruler" aria-hidden="true">
              {Array.from({ length: BARS }, (_, i) => (
                <span key={i}>{i + 1}</span>
              ))}
            </div>
            <ul className="sb-tracklist">
              {tracks.map((track) => (
                <li key={track.id} className={cx('sb-track', `stem-${track.stem}`)}>
                  <div className="sb-track-head">
                    <span className="sb-btn sb-btn-clear sb-track-name">
                      <span className="sb-chip" aria-hidden="true" />
                      <span className="sb-track-words">
                        <Data>{track.name}</Data>
                        <small>{track.kind}</small>
                      </span>
                    </span>
                    <Switch className="sb-small sb-mute" spoken={fill(W.muteOf, track.name)}>
                      {W.mute}
                    </Switch>
                    <Switch className="sb-small sb-solo" spoken={fill(W.soloOf, track.name)}>
                      {W.solo}
                    </Switch>
                  </div>
                  <div className="sb-lane" data-handles="">
                    {track.blocks.map((block) => {
                      const isChosen = track.id === chosen.track && block.from === chosen.from;
                      const pattern = track.id === 'beat';
                      const times = (block.to - block.from) / 2;
                      return (
                        <div
                          key={block.from}
                          className={cx(
                            'sb-block sb-ablock',
                            isChosen && 'is-chosen',
                            pattern && 'is-pattern'
                          )}
                          style={{ left: at(block.from), width: span(block.from, block.to) }}
                        >
                          <button
                            type="button"
                            className="sb-ablock-body"
                            aria-pressed={isChosen}
                            aria-label={fill(W.blockOf, track.name, block.from, block.to - 1)}
                          >
                            <Wave
                              seed={block.seed}
                              count={(block.to - block.from) * 10}
                              quiet={block.quiet}
                            />
                          </button>
                          {pattern &&
                            Array.from({ length: times - 1 }, (_, i) => (
                              <i
                                key={i}
                                className="sb-repeatmark"
                                aria-hidden="true"
                                style={{ left: `${((i + 1) / times) * 100}%` }}
                              />
                            ))}
                          {pattern && block.from === 9 && (
                            <button
                              type="button"
                              role="slider"
                              aria-label={W.repeatHandle}
                              aria-valuemin={1}
                              aria-valuemax={16}
                              aria-valuenow={times}
                              aria-valuetext={fill(W.repeatTimes, times)}
                              data-handle=""
                              className="sb-handle sb-handle-repeat"
                            />
                          )}
                          {isChosen && (
                            <>
                              <button
                                type="button"
                                role="slider"
                                aria-label={W.trimStart}
                                aria-valuemin={1}
                                aria-valuemax={block.to - 1}
                                aria-valuenow={block.from}
                                aria-valuetext={fill(W.barN, block.from)}
                                data-handle=""
                                className="sb-handle sb-handle-trim is-start"
                              />
                              <button
                                type="button"
                                role="slider"
                                aria-label={W.trimEnd}
                                aria-valuemin={block.from + 1}
                                aria-valuemax={BARS + 1}
                                aria-valuenow={block.to}
                                aria-valuetext={fill(W.barN, block.to - 1)}
                                data-handle=""
                                className="sb-handle sb-handle-trim is-end"
                              />
                              <button
                                type="button"
                                role="slider"
                                aria-label={W.fadeIn}
                                aria-valuemin={0}
                                aria-valuemax={16}
                                aria-valuenow={2}
                                aria-valuetext={fill(W.beats, 2)}
                                data-handle=""
                                className="sb-handle sb-handle-fade is-in"
                              />
                              <button
                                type="button"
                                role="slider"
                                aria-label={W.fadeOutHandle}
                                aria-valuemin={0}
                                aria-valuemax={16}
                                aria-valuenow={4}
                                aria-valuetext={fill(W.beats, 4)}
                                data-handle=""
                                className="sb-handle sb-handle-fade is-out"
                              />
                              <i className="sb-fadeline is-in" aria-hidden="true" />
                              <i className="sb-fadeline is-out" aria-hidden="true" />
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ul>
            <div className="sb-lanes-over" aria-hidden="true">
              <span className="sb-playhead" style={{ left: at(7) }} />
            </div>
          </div>
          <i className="sb-moresign" aria-hidden="true" />
        </section>
        <div className="sb-arrange-foot">
          <p>{W.arrangeHint}</p>
          <p>
            <Data>{fill(W.patternLine, tracks[2].name, 4)}</Data>
          </p>
        </div>
      </div>
    </Shell>
  );
}
