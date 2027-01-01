// @vitest-environment node
import { test, expect } from 'vitest';
import { expandFiles, openSongs, songsIn } from './importFiles.js';
import { zipSync, strToU8 } from 'fflate';
function archive(names) {
  const bytes = zipSync(Object.fromEntries(names.map((n) => [n, strToU8('audio')])));
  return [{ name: 'test.zip', size: bytes.length, arrayBuffer: async () => bytes.buffer }];
}
test('unzips only visible audio and preserves folders', async () => {
  const result = await expandFiles(
    archive([
      'song/test.wav',
      '__MACOSX/file.wav',
      '.hidden.mp3',
      'folder/text.txt',
      'drums.wav',
      '../bass.wav',
    ])
  );
  expect(result.map((x) => x.name).sort()).toEqual(['drums.wav', 'song/test.wav']);
  expect(result[0].file.size).toBe(5);
});
test('refuses empty or oversized selections', async () => {
  for (const files of [
    [],
    archive(['readme.txt']),
    archive(Array.from({ length: 33 }, (_, i) => i + '.wav')),
  ])
    await expect(expandFiles(files)).rejects.toThrow();
});

const entry = (name) => ({ name, file: new File(['x'], name.split('/').pop()) });
test('sorts a pile of files into whole songs and songs made of stems', () => {
  const songs = songsIn(
    [
      'Night Bus.mp3',
      'Drums of War.mp3',
      'Set A/vocals.wav',
      'Set A/drums.wav',
      'Set A/bass.wav',
      'Set A/other.wav',
    ].map(entry)
  );
  expect(songs.map((s) => [s.name, s.entries.length])).toEqual([
    ['Night Bus', 1],
    ['Drums of War', 1],
    ['Set A', 4],
  ]);
  expect(songs[2].slots).toEqual({ vocals: 0, drums: 1, bass: 2, other: 3 });
});
test('names loose stems after their song', () => {
  const [song, ...more] = songsIn(
    ['Rain - Vocals.wav', 'Rain - Drums.wav', 'Rain - Bass.wav', 'Rain - Other.wav'].map(entry)
  );
  expect(more).toEqual([]);
  expect(song.name).toBe('Rain');
});
test('two ZIPs of stems stay two songs, named after the ZIPs', async () => {
  const zip = (name) =>
    new File(
      [
        zipSync(
          Object.fromEntries(
            ['vocals', 'drums', 'bass', 'other'].map((s) => [s + '.wav', new Uint8Array([1])])
          )
        ),
      ],
      name
    );
  const songs = await openSongs([
    zip('First.zip'),
    zip('Second.zip'),
    new File(['x'], 'Third.mp3'),
  ]);
  expect(songs.map((s) => [s.name, !!s.slots])).toEqual([
    ['First', true],
    ['Second', true],
    ['Third', false],
  ]);
  await expect(openSongs([new File(['x'], 'notes.txt')])).rejects.toThrow('No audio files');
});
