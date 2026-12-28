import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Timeline from './Timeline.jsx';
import { takesProject } from './generate.js';
import { commit, findBlock, history, redo, undo } from './model.js';

afterEach(cleanup);

// jsdom has no canvas: the drawing is checked in the browser by bench/shots.mjs.
HTMLCanvasElement.prototype.getContext = () => null;

const made = takesProject();
let latest;
function Host() {
  const [h, setH] = useState(() => history(made.project));
  latest = h;
  return (
    <Timeline
      project={h.now}
      sources={made.sources}
      onCommit={(next) => setH((old) => commit(old, next))}
      onUndo={() => setH(undo)}
      onRedo={() => setH(redo)}
      makeWorker={() => ({ postMessage() {}, terminate() {} })}
      peaksStore={null}
      playheadBeat={24}
    />
  );
}
const block = (id) => document.querySelector(`[data-block="${id}"]`);
const press = (element, key, more) => fireEvent.keyDown(element, { key, ...more });

describe('the timeline by keyboard', () => {
  it('names every block and puts one in the tab order', () => {
    render(<Host />);
    expect(block('vocal-9').textContent).toBe('Lead vocal, bars 9 to 12');
    expect(document.querySelectorAll('[data-block][tabindex="0"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-block]')).toHaveLength(7);
  });

  it('moves a block by the snap, and undo and redo bring it back and forth', () => {
    render(<Host />);
    press(block('vocal-9'), 'ArrowRight', { altKey: true });
    expect(findBlock(latest.now, 'vocal-9').block.start).toBe(36);
    press(block('vocal-9'), 'z', { metaKey: true });
    expect(findBlock(latest.now, 'vocal-9').block.start).toBe(32);
    press(block('vocal-9'), 'z', { metaKey: true, shiftKey: true });
    expect(findBlock(latest.now, 'vocal-9').block.start).toBe(36);
  });

  it('chooses, then splits at the playhead, duplicates, changes gain and deletes', () => {
    render(<Host />);
    fireEvent.click(block('vocal-5'));
    press(block('vocal-5'), 's');
    expect(latest.now.tracks[0].blocks.map((b) => b.start)).toEqual([16, 24, 32]);
    press(block('vocal-5'), ']');
    expect(findBlock(latest.now, 'vocal-5').block.gain).toBe(1);
    press(block('vocal-5'), 'd');
    expect(latest.now.tracks[0].blocks).toHaveLength(4);
    press(block('vocal-5'), 'Delete');
    expect(latest.now.tracks[0].blocks).toHaveLength(3);
    expect(latest.past).toHaveLength(4);
  });

  it('gives the chosen block its handles, which the arrows move', () => {
    render(<Host />);
    fireEvent.click(block('vocal-9'));
    press(screen.getByRole('slider', { name: 'End of the block', hidden: true }), 'ArrowLeft');
    expect(findBlock(latest.now, 'vocal-9').block.length).toBe(12);
    press(screen.getByRole('slider', { name: 'Fade in', hidden: true }), 'ArrowRight');
    expect(findBlock(latest.now, 'vocal-9').block.fadeIn).toBe(5);
  });

  it('chooses take parts and moves a join', () => {
    render(<Host />);
    fireEvent.click(
      screen.getByRole('button', { name: /^Lead vocal Voice|Lead vocalVoice/, expanded: false })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use take 2 for bars 5 to 6' }));
    const pick = () => latest.now.tracks[0].takes.pick;
    expect(pick()[0]).toEqual({ start: 16, end: 24, takeId: 'take-2' });
    press(screen.getByRole('slider', { name: /from take 1$/ }), 'ArrowLeft');
    expect(pick()[0].end).toBe(20);
  });

  it('switches a track off and on', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('switch', { name: 'Mute Nylon guitar' }));
    expect(latest.now.tracks[1].muted).toBe(true);
  });
});
