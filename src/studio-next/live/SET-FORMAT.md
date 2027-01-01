# The set format, version 1

A **set** is one live performance, kept as the moves that were made, not as sound. Up to three songs
play at a time, one on each side; a set can use any number of songs, one after another. This file is the format. `setFormat.js` beside it makes, checks and reads sets, and
`setFormat.test.js` holds the rules as tests.

**This is a one-way door.** Once a set made by a released build exists on someone's device,
every later build must still read it and must play it back the same. Change this file only by
adding a new version and a reader that upgrades the old one. Nothing here has shipped yet, so
until the owner approves it the format may still change freely.

## The three promises

1. **The engine plays from events, and only from events.** A press on the screen does not
   reach the song player directly. It becomes an event stamped with an engine frame a little
   ahead (the start of the next block), and the player acts on the event. So the list of
   events is by construction everything that shaped the sound, and playing the list again gives
   the same samples.
2. **An event holds what was decided, not how.** Line up stores where the song landed. Match
   key stores the number of semitones. Play stores the beat the song started on. Replay never
   runs analysis and never repeats a decision, so a better beat finder next year cannot change
   an old set.
3. **Every event has two times.** `at` is the engine frame (whole number, counted from the
   start of the recording, at `sampleRate`): this is what makes replay sample-identical. `beat`
   is the same moment in project beats (quarter notes, a decimal number): this is what Arrange
   uses, so the moves keep their musical place when the tempo is changed afterwards. When the
   two disagree after an edit, a set that has become a project follows `beat`; the set itself
   is never edited.

## The file

JSON, UTF-8. Numbers are IEEE doubles; frames are whole numbers below 2^53.

```json
{
  "format": "sattari-set",
  "version": 1,
  "sampleRate": 48000,
  "blockFrames": 128,
  "stemGlideMs": 30,
  "blendCurve": "smooth",
  "moveGlideMs": 20,
  "stretcher": { "name": "rubberband", "version": "3.3.0", "options": "live-r3" },
  "made": "2026-12-26T21:14:03Z",
  "songs": [],
  "events": []
}
```

| Field         | Meaning                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stemGlideMs` | How long a stem takes to go out or come in. Straight line. Fixed per set so replay does not depend on a later default.                                 |
| `blendCurve`  | `smooth`: song 1 plays at cos(x·π/2), song 2 at sin(x·π/2), x from 0 to 1. The desktop's default. Other names are reserved.                            |
| `moveGlideMs` | Blend, level and tempo values glide in a straight line to each new value over this long, so no move clicks.                                            |
| `stretcher`   | What changed tempo and key when the set was played. Replay with another stretcher is allowed but is then not sample-identical; the reader must say so. |

### A song

```json
{
  "hash": "sha256:9f2c...",
  "name": "Night Ferry",
  "seconds": 213.42,
  "sourceRate": 44100,
  "bpm": 124.0,
  "key": "A minor",
  "beatsPerBar": 4,
  "steady": true,
  "map": [
    [0, 0.512],
    [1, 0.996],
    [2, 1.48]
  ],
  "analysis": "sattari-analysis 3",
  "stems": { "from": "split", "model": "htdemucs", "modelVersion": "4" }
}
```

- `hash` is the SHA-256 of the file's bytes. A set names its songs by content, never by path.
  The audio is not in the set.
- `map` is the beat map as it was used: pairs of (song beat, seconds into the file), song beat 0
  being the first downbeat. It is frozen into the set (promise 2). Between points the position
  is a straight line; past the ends it continues at `bpm`. A song whose beat is not steady has
  `steady: false` and a two-point map (a straight line).
- `stems.from`: `split` (separated on this device), `given` (the person brought stem files),
  `whole` (never separated). `model` and `modelVersion` matter for replay: other stems, other
  sound.

### An event

```json
{ "at": 96000, "seq": 7, "beat": 4.0, "type": "stem", "song": 1, "stem": "drums", "in": false }
```

Events are ordered by (`at`, `seq`). `seq` counts from 0 with no gaps. `song` is the side, 0, 1
or 2, and points into `songs` through the latest `load` for that side. A side takes a third and a
fourth song the same way: a new `load` on it, which stops what was there.

| `type`       | Fields                            | What it does                                                                                          |
| ------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `load`       | `song`, `ref`                     | Side `song` now holds `songs[ref]`, stopped at song beat 0, every stem in, level 0 dB, key 0.         |
| `clear`      | `song`                            | The side is empty.                                                                                    |
| `play`       | `song`, `songBeat`                | The song starts at `songBeat` (already snapped to where it was heard to start).                       |
| `stop`       | `song`                            | The song stops and keeps its place.                                                                   |
| `jump`       | `song`, `songBeat`, `cause?`      | The read position moves. `cause: "lineUp"` when Line up made the move; it changes nothing in replay.  |
| `follow`     | `song`, `on`                      | Whether the song follows the shared tempo through its beat map (on), or plays at its own speed (off). |
| `tempo`      | `bpm`, `g?`                       | The shared tempo.                                                                                     |
| `key`        | `song`, `semitones`, `cause?`     | The song is moved by this many semitones (decimals allowed), tempo unchanged. `cause: "matchKey"`.    |
| `stem`       | `song`, `stem`, `in`              | `stem` is `vocals`, `drums`, `bass` or `other`.                                                       |
| `stemsReady` | `song`                            | From here the four stems play instead of the whole song. Before it, `stem` events are not allowed.    |
| `blend`      | `x`, `g?`                         | 0 is all song 1, 1 is all song 2.                                                                     |
| `level`      | `song`, `db`, `g?`                | Between -60 (silent) and +6.                                                                          |
| `loop`       | `song`, `on`, `fromBeat`, `beats` | On: the song repeats `beats` song beats from `fromBeat`. Off: it plays on from where it is.           |
| `start`      | `song`, `songBeat`                | Sets the song's place to start from. It moves nothing; going there is a `jump` with `cause: "start"`. |
| `tone`       | `song`, `band`, `db`, `g?`        | `band` is `low`, `mid` or `high`; between -60 and +6.                                                 |
| `filter`     | `song`, `x`, `g?`                 | -1 to 0 cuts the highs more and more towards -1; 0 is off; 0 to 1 cuts the lows.                      |
| `end`        |                                   | The last event. `at` is the length of the set.                                                        |

A move that waits for the next bar is one event, stamped with the moment it took effect, not
the moment of the press; it may carry `cause: "bar"`. Swapping a stem between the songs is two
`stem` events at the same `at`.

**Where a set starts.** Before any event: the blend is 0.5 (both songs at equal power), both
sides are empty. After a `load` the side is stopped at song beat 0 with every stem in, level
0 dB, key 0, following the shared tempo (`follow` on), no loop, tone and filter flat; a `load`
on a side that is playing stops it first. A recorder must not lean on these: it writes the
shared tempo, the blend, and each side's level, key and `follow` as events at frame 0 (or at
the `load`), so that the list alone says how the set began.

`g` marks a dragged move: `"begin"`, `"move"` or `"end"`. While dragging at most one `move` is
kept per 256 frames; `end` is always kept. A single press has no `g`.

Unknown fields are kept and ignored. **An event of a type the reader does not know is kept and
skipped**, as long as it has `at`, `seq`, `beat` and a `type`: so a later build can add a kind of
move without making its sets unreadable here. The reader must then say that the set may not
sound as it did, and name the types it skipped (`skippedTypes`). A known type with a bad field
is still an error. Two things are not settled by this version and will need their own: the
exact filters behind `tone` and `filter` (the player has none yet), which become part of the
sound the same way the stretcher is.

## How a set opens in Arrange

This is the mapping the format was shaped for. The code for it is step 4 of the brief.

- The project's tempo map comes from the `tempo` events, placed by `beat`.
- **One track for each stem of each song** (four for each song), in the stem's colour, named for the
  song and the stem.
- A **block** on a track is a stretch where the song was playing and that stem was in. A block
  holds the song's `hash`, the stem, the song beat it starts on, the song's `map` and the key
  move. So it is drawn from the source file at full quality, and when the tempo changes it is
  re-timed by beats, not by seconds.
- A `stem` event is a block's edge with a fade of `stemGlideMs`. A `jump` ends one block and
  starts the next.
- `blend` and `level` together are one **level line** per song, shared by its four tracks.
  Where the line reaches silence it becomes a block's fade or edge; elsewhere it is kept as a
  line of points on the track.
- Before `stemsReady` the song is one block on a single track for the whole song.

## Open, and why they are flagged now

1. **A level line on a track.** Arrange has block fades but no line of level points. Without
   one, a slow blend can only be drawn as one long fade, which is right when the blend runs to
   an end and wrong when it stops half way. This needs the timeline and the engine to agree
   (see the status file, "Needs from others").
2. **Stems that arrive late.** What was heard before `stemsReady` was the whole song; the four
   stems do not add up to exactly the same samples. Export "equal to what was heard" therefore
   has to play the whole song up to that event, which is what the mapping above does.
3. **The stretcher is part of the sound.** A set replays sample-identical only with the same
   stretcher build. The format records which; it cannot make two stretchers agree.

## Local playback profile, 2026-12-30

Version 1 fields are frozen for the live preview. The r3-short-worker profile adds
an optional changes array to each event. Entries are resolved per voice, with index
(side × 4 + stem), target bpm, pitch in semitones, muted, gain and glide in frames.
A restart adds pos (offset into the prepared source, in frames) and playing.
The audio thread acknowledges the effective frame. Sources live separately by hash.
The project keeps the original set intact and derives editable blocks from changes.
A reader without this profile should warn that playback can differ.

### Performance moves in the short-worker profile

The optional per-voice fields are tone (three linear gains, low to high), cutoff
(one-pole coefficient, 1 for bypass), and loop (start inclusive, end exclusive
in prepared frames, or null). Master level is included in each target gain.
A cue sets a start marker. Returning to it records the resulting playback position.
Loop changes also record the new position. Empty fields on older sets mean unity
tone, open filter and no loop. A cut preserves earlier points for filter history.
The shared timeline now draws and edits level points directly. Editing a point
changes the block in the project and leaves the original event log intact.

### Aligned drum cuts and stretch dynamics

A change can now carry an optional treatment object. The attack flag restores
three-band source dynamics after a tempo-only stretch. The optional grid field
is the source downbeat in seconds, before any tempo transformation. Only the
drum voice has a numeric grid. A zero downbeat is valid. A missing or null grid
leaves the original rhythmic placement intact. Without treatment, replay uses
the older unprocessed stretch. The same fields travel on each Arrange block
and participate in the transformed-take cache key.

Tight drums moves attacks. Compare the original groove with the switch off
when evaluating stretch fidelity. Timing changes also affect a direct onset
comparison against the original unedited song.

The optional boolean `compact` on a drum treatment selects a 60 ms search
radius, an 8 ms timing tolerance and shorter crossfades around the attack
with 12 ms of padding. Missing or false retains the earlier treatment.
New stem toggles store a 4 ms gain ramp. Replay uses the saved frame count.

New Light correction takes store `natural: true` on the drum voice. It
preserves a nearby competing accent instead of moving the strongest nearby
hit. `focused: true` applies gentler low and midrange gain correction to
tempo-only stretches in Light correction and Original groove. Missing flags
retain the earlier sound, including the legacy compact windows. Tight drums
uses the original full correction. The playback buffer preference affects
monitoring only.

### Three songs, 2026-12-31

`song` can be 2: a third side, with voices 8 to 11 (side × 4 + stem). Nothing about sides 0
and 1 changed, so a set made with two songs reads and replays exactly as before. A build from
before this date refuses a set that uses the third side, and says so; it does not play part
of it.

- `blend` still moves between sides 0 and 1 only. Side 2 has the gain both of those have in
  the middle (√½) at every blend, and is moved by its own `level`.
- `follow` may carry `times`: 2 or 0.5 when the song counts double or half against the shared
  tempo. Left out, it is 1. As with every decision, replay uses the resolved `bpm` of each
  change and never works `times` out again.
- In Arrange there are up to twelve tracks for three songs.
