# Where this came from

The owner's own code, in the desktop repository StemDeck-iPhone, branch `codex/iphone-studio`,
commit 3b14d95, read and not changed there. Licensed here as the rest of this project.

| Here | From | SHA-256 of the source |
|---|---|---|
| `src/analysis.cpp` | `plugins/stemdeck/src/TrackAnalysis.cpp` | `4021d5821209870812137fd0dae87d1b639fd917b8659ee7fb774a744d14f191` |
| `src/SattariHpcpChroma.h` | `core/include/sattari_audio_core/SattariHpcpChroma.h` | `6ac5679965948d26533975840c50abbd07916d6f97f7d029a5684b4b661b025c` |
| `src/SattariKeyDetector.h` | `core/include/sattari_audio_core/SattariKeyDetector.h` | `7b0e65a300b586a13bf78ace9875c8087f5e4abec64f6e294865d4e6e7a996e0` |

Changes: JUCE's buffer, FFT and helpers replaced (`src/fft.h` is new, written here); the
analysis functions are otherwise the desktop's text. Left out: the neural models, the key
naming, `goertzelPower` and the level reading. Added: the second tempo candidate
(`secondTempo`), which the desktop's DSP does not have. The key profiles are the published
ones named in the header (Sha'ath is the one used).
