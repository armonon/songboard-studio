import { describe, expect, it } from 'vitest';
import {
  audioClip,
  audioTrack,
  emptyArrangement,
  migrateArrangement,
  validateArrangement,
} from '../../utils/arrangementModel.js';
import { migrateToBeats, toSecondsProject } from './beatsProject.js';
import { beatToSeconds, secondsToBeat } from './tempoMap.js';

function old() {
  const project = emptyArrangement();
  const track = audioTrack('One');
  const clip = audioClip('asset', 'a', 2.5, 1.3);
  clip.offset = 0.25;
  track.clips.push(clip);
  track.automation = { volume: [{ time: 3.7, value: 50 }] };
  project.tracks.push(track);
  project.locators = [{ id: 'm', name: 'Verse', time: 8 }];
  return project;
}

describe('the project in beats', () => {
  it('places clips, curves and markers in beats and keeps audio lengths in seconds', () => {
    const beats = migrateToBeats(old(), { bpm: 97, loop: { enabled: true, start: 2, end: 4 } });
    expect(beats.version).toBe(2);
    expect(beats.tempoMap).toEqual([{ beat: 0, bpm: 97 }]);
    expect(beats.signature).toEqual({ numerator: 4, denominator: 4 });
    const [clip] = beats.tracks[0].clips;
    expect(clip.startBeat).toBeCloseTo((1.3 * 97) / 60, 12);
    expect(clip).not.toHaveProperty('start');
    expect(clip).toMatchObject({ duration: 2.5, offset: 0.25, followsTempo: false });
    expect(beats.tracks[0].automation.volume[0].beat).toBeCloseTo((3.7 * 97) / 60, 12);
    expect(beats.markers[0].beat).toBeCloseTo((8 * 97) / 60, 12);
    expect(beats.loop.end).toBeCloseTo((4 * 97) / 60, 12);
  });

  it('goes back to seconds with the same numbers, and old files still open', () => {
    const project = old();
    for (const bpm of [20, 97, 120, 133.33, 300]) {
      const back = toSecondsProject(migrateToBeats(project, { bpm }));
      expect(back).toEqual(project);
      expect(() => validateArrangement(back)).not.toThrow();
    }
    const saved = { arranger: migrateToBeats(project, { bpm: 97 }) };
    expect(migrateArrangement(saved)).toEqual(project);
    expect(migrateArrangement({ arranger: project })).toBe(project);
  });

  it('converts through several tempos both ways', () => {
    const map = [
      { beat: 0, bpm: 120 },
      { beat: 8, bpm: 60 },
      { beat: 12, bpm: 180 },
    ];
    expect(beatToSeconds(map, 8)).toBe(4);
    expect(beatToSeconds(map, 12)).toBe(8);
    expect(beatToSeconds(map, 15)).toBe(9);
    for (const time of [0, 1.5, 4, 6, 8, 20]) {
      expect(beatToSeconds(map, secondsToBeat(map, time))).toBeCloseTo(time, 12);
    }
  });
});
