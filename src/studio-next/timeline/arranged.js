// The song as arranged: what Arrange draws and plays, what Mix plays and what Finish exports.
// There is this one description so that the three cannot disagree.
//
//   beats   how long the song is
//   make    { [makeTrackId]: blocks }    only the Make tracks whose blocks were changed
//   takes   { [recordTrackId]: blocks }  only the recorded and brought-in tracks that were
//
// A track in neither is played as it always was, so an untouched project sounds and exports
// the same, sample for sample.
import { fromShell } from './shellProject.js';

export function arrangedSong(doc) {
  const { project, edited, songBeats } = fromShell(doc);
  const blocksOf = (id) => project.tracks.find((t) => t.id === id).blocks;
  const pick = (prefix, ids) =>
    Object.fromEntries(ids.map((id) => [id, blocksOf(`${prefix}:${id}`)]));
  return {
    beats: songBeats,
    make: pick('make', edited.make),
    takes: pick('record', edited.takes),
    edited: edited.make.length + edited.takes.length > 0,
  };
}
