# Song analysis: tempo, beats, key

A port of the desktop app's DSP analysis (PROVENANCE.md). No neural models.

```js
import { analyzeSong } from 'src/studio-next/analysis/analyzeSong.js';
const found = await analyzeSong(audioBuffer);
// { bpm, secondBpm, firstBeat, downbeat, beatsPerBar, key, keyConfidence, seconds, beats }
```

| | |
|---|---|
| `build-native.sh` | native build and checks; `DESKTOP=<StemDeck-iPhone>` also builds the desktop's own code |
| `build-wasm.sh` | the committed `src/studio-next/analysis/sattari-analysis.wasm` (needs Emscripten) |
| `test/compare.mjs` | WebAssembly against both native programs |
| `test/score.mjs` | the labelled real songs (`VALIDATION=...`) |

## Results, 2026-12-26

Apple M3, Node 22. Run these through the shared queue; load average was 6 to 25.

**Against the desktop's code** (its `TrackAnalysis.cpp` compiled unchanged, with a small
stand-in for JUCE that uses this port's FFT, not Apple's): on 196 generated songs (clicks, and
clicks with chords, 90 to 174 BPM, 44.1 and 48 kHz) the WebAssembly, the native port and the
desktop code give the same tempo, beats and key.

On bare clicks all three read some tempos as 3:2 or double: 3 of 85 at 44.1 kHz (94, 102,
111), 5 of 85 at 48 kHz (93, 94, 102, 110, 118). That is the desktop's behaviour, kept.

**Real songs** (read only, internal; not committed), decoded by ffmpeg:

| 50 GiantSteps previews, tempo | 44.1 kHz | 48 kHz | the web's guess (48 kHz) |
|---|---|---|---|
| right within 4% | **39** | 39 | 29 |
| double or half | 2 | 2 | 4 |
| 3:2 or 4:3 | 4 | 4 | 9 |
| other | 5 | 5 | 8 |

Where the tempo is wrong, the second reading is right for 4 of the 11. **The desktop's 3:2 rule
was fitted on the GiantSteps set these 50 come from**, so 39 of 50 is not a held-out figure.

| 30 FMAK songs, key, the same song by song | port, 44.1 kHz | port, 48 kHz | the web's current guess |
|---|---|---|---|
| exact | 19 | 20 | **23** |
| relative / parallel / fifth / semitone / other | 0 / 4 / 4 / 2 / 1 | 0 / 4 / 3 / 2 / 1 | 1 / 1 / 1 / 2 / 2 |
| right where the other was not (44.1 kHz) | 2 | | 6 |

**Keep the current key guess; do not use the port's key.** (On the first 22 songs the current
guess has 16, as the record stream found.) Per song: `scores/key-fmak-30.txt`; tempo:
`scores/tempo-giantsteps-50.txt`.

Time: a 2-minute preview 0.8 to 1 s (more when the Mac was busier); songs of 2.5 to 7.5 minutes
1 to 3.8 s; median 7.4 ms for each second of audio at 44.1 kHz.

## Not done

- Not run in a browser: the Worker is tested with a stand-in, the module in Node.
- There is no tempo confidence that works (`SAT_AN_BPM_CONFIDENCE` in the C result was lower when the
  tempo was right, so the JavaScript does not give it). The key confidence is not measured.
- No second key.
