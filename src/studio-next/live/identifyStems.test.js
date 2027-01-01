import { test } from 'vitest';
import assert from 'node:assert';
import { identifyStems } from './identifyStems.js';

test('identifyStems basic functionality', () => {
  const paths = [
    'Vocals/take.wav',
    'Drums/track.mp3',
    'Bass/guitar.wav',
    'Other/sound.mp3',
    'mixture.wav',
  ];

  const result = identifyStems(paths);

  assert.strictEqual(result.slots.vocals, 0);
  assert.strictEqual(result.slots.drums, 1);
  assert.strictEqual(result.slots.bass, 2);
  assert.strictEqual(result.slots.other, 3);
  assert.strictEqual(result.single, null);
});

test('identifyStems ambiguous and ignored files', () => {
  const paths = [
    'Vocals/take.wav',
    'Bass_drums.wav',
    'vox.wav',
    'percussion.mp3',
    '__MACOSX/file.wav',
    '.hidden.wav',
    'nonaudio.txt',
    'mixture.wav',
  ];

  const result = identifyStems(paths);

  assert.deepStrictEqual(result.ambiguous, [0, 1, 2]);
  assert.deepStrictEqual(result.ignored, [4, 5, 6, 7]);
  assert.strictEqual(result.single, null);
});

test('identifyStems case insensitive and camelCase support', () => {
  const paths = ['remix/songVocals.wav', 'DRUMS/track.mp3', 'bass/guitar.wav', 'Other/sound.mp3'];

  const result = identifyStems(paths);

  assert.strictEqual(result.slots.vocals, 0);
  assert.strictEqual(result.slots.drums, 1);
  assert.strictEqual(result.slots.bass, 2);
  assert.strictEqual(result.slots.other, 3);
});

test('identifyStems no false positives', () => {
  const paths = ['embargo.wav', 'bassoon.wav', 'remix/track.wav'];

  const result = identifyStems(paths);

  assert.deepStrictEqual(result.ambiguous, [0, 1, 2]);
  assert.deepStrictEqual(result.ignored, []);
});
test('single file and hidden resource forks', () => {
  const result = identifyStems(['song/._mix.wav', 'song/mix.wav']);
  assert.equal(result.single, 1);
  assert.deepEqual(result.ignored, [0]);
});
test('each input is accounted for once', () => {
  const files = [
    'Vox.wav',
    'vox.aif',
    'drums.wav',
    'bass.wav',
    'misc.flac',
    'other.wav',
    'mixture.wav',
    'readme.txt',
  ];
  const r = identifyStems(files);
  assert.deepEqual(
    [...Object.values(r.slots), ...r.ambiguous, ...r.ignored, r.single]
      .filter((x) => x !== null)
      .sort(),
    files.map((_, i) => i)
  );
});
