# Vendored DSP: where every file came from

These files are copied byte for byte from the Sattari plug-in suite. **Do not edit them here.**
Fixes go in the wrapper code under `wasm/dsp/src/` and are listed at the bottom of this file.

|                       |                                                                 |
| --------------------- | --------------------------------------------------------------- |
| Source repository     | `sattari-plugins-suite` (local checkout `sattari-plugins-main`) |
| Branch                | `feature/premier-8-review`                                      |
| Pinned commit         | `1cd7e887b1d386b6686973c1b4e52a6ad0c7d050`                      |
| Commit date           | 2026-12-25T10:29:01-08:00                                       |
| Licence of the source | GNU GPL version 3 (the repository's `LICENSE`)                  |
| Copied on             | 2026-12-25                                                      |

The branch was still being changed on the day of the copy. Nobody has named this commit "stable";
it is simply the tip at the time. `SattariDrumKit.h` and `SattariStepClock.h` are the same on every
local branch of the source (last changed 2026-08-09 and 2026-08-07).

## Files

"Last changed" is the newest commit that touched the file, as seen from the pinned commit.
"sha256" is the first 16 hex digits of the copied file.

| File here (under `vendor/`)                         | Path in the source repository                                    | Last changed        | sha256             | Licence |
| --------------------------------------------------- | ---------------------------------------------------------------- | ------------------- | ------------------ | ------- |
| `sattari_audio_core/premier/Contract.h`             | `core/include/sattari_audio_core/premier/Contract.h`             | 895d3658 2026-12-24 | `39420052b5f564c6` | GPLv3   |
| `sattari_audio_core/premier/engine/EngineCommon.h`  | `core/include/sattari_audio_core/premier/engine/EngineCommon.h`  | 0925a1f7 2026-12-25 | `422e4d61223f6ff9` | GPLv3   |
| `sattari_audio_core/premier/engine/Formant.h`       | `core/include/sattari_audio_core/premier/engine/Formant.h`       | 256a60ab 2026-12-24 | `6d473e726141b550` | GPLv3   |
| `sattari_audio_core/premier/engine/SpliceShifter.h` | `core/include/sattari_audio_core/premier/engine/SpliceShifter.h` | 0925a1f7 2026-12-25 | `0883433300290973` | GPLv3   |
| `sattari_audio_core/premier/notes/NoteControls.h`   | `core/include/sattari_audio_core/premier/notes/NoteControls.h`   | b7aeb91d 2026-12-25 | `da0c35111dd4eacb` | GPLv3   |
| `sattari_audio_core/premier/notes/NoteDecider.h`    | `core/include/sattari_audio_core/premier/notes/NoteDecider.h`    | 3f50bba6 2026-12-25 | `403fb0ccba01f201` | GPLv3   |
| `sattari_audio_core/premier/notes/PitchTracker.h`   | `core/include/sattari_audio_core/premier/notes/PitchTracker.h`   | 9633e920 2026-12-24 | `cd52ffa6f5f3e8f0` | GPLv3   |
| `sattari_audio_core/premier/style/Style.h`          | `core/include/sattari_audio_core/premier/style/Style.h`          | c50ace5a 2026-12-24 | `d6d7e3a747cb9446` | GPLv3   |
| `sattari_audio_core/premier/style/LegacyScales.h`   | `core/include/sattari_audio_core/premier/style/LegacyScales.h`   | c50ace5a 2026-12-24 | `683b37bafcdeee2c` | GPLv3   |
| `sattari_audio_core/SattariDrumKit.h`               | `core/include/sattari_audio_core/SattariDrumKit.h`               | eb9e5d23 2026-08-09 | `fa0ac52a65f41cb6` | GPLv3   |
| `sattari_audio_core/SattariStepClock.h`             | `core/include/sattari_audio_core/SattariStepClock.h`             | 8658b3dd 2026-08-07 | `3d4801b6724f5b12` | GPLv3   |
| `plugins/auto-pitch/src/premier/PremierTargets.h`   | `plugins/auto-pitch/src/premier/PremierTargets.h`                | 07034fb8 2026-12-24 | `b4742c0ce06924d2` | GPLv3   |

To check a copy: `git -C <source> show 1cd7e887b1d386b6686973c1b4e52a6ad0c7d050:<path> | shasum -a 256`.

## What was left out, and why

- The other 17 premier headers (`GrainShifter.h`, `presets/*`, most of `style/*`) are not needed for
  live tuning by key and scale. Some of them use `<fstream>`, `<mutex>` and `<locale>`, which the
  browser build avoids.
- `plugins/auto-pitch/src/premier/PremierVoice.h` (the plug-in's own glue for Mix, Live and Lowest,
  harmony feeds, vowel colour and formant controls) was **not** copied. It includes the older
  `SattariLivePitchEngine.h`, which phase 0 was told not to use. `wasm/dsp/src/voice_tuner.h` (used by
  `sat_tuner.cpp` and by the rack's Auto Pitch, `fx_pitch.h`) repeats
  only its Live / Lowest path: `LiveTracker` -> `NoteDecider` -> `SpliceShifter`.
- The older `ExtremeLivePitchEngine` is not used anywhere.

## Fixes made in wrapper code

The vendored files compile unchanged. One fault in them is worked around outside them:

1. **`reset()` does not give back a new instrument.** Measured: after one take of the
   `slay-demons` clip, `reset()` and the same take again gives different audio (largest sample
   difference 0.49 of full scale, first at 1.97 s), in both delay settings. Restoring only the
   `NoteDecider` from a copy removes the difference; restoring only the tracker or only a
   shifter does not. So the fault is in `NoteDecider`. By reading the code (not measured
   further): `NoteDecider::reset()` and `prepare()` leave `lastJump`, `sinceNote`,
   `vibratoLow`, `vibratoHigh` and `turns` as the last take left them, and after a take with a
   fast leap a stale `lastJump` makes `stableSpan()` refuse notes near the start of the next
   take.
   **Workaround, in `src/voice_tuner.h`:** `prepare` builds new engine objects and
   keeps a copy of each as prepared; `reset` copies them back. Nothing is allocated in
   `reset`. Checked by `test/native_check.cpp` ("a take after reset equals the first take"),
   which fails without the workaround.
   **For the engine's owner:** the plug-in's `PremierVoice::resetLane()` calls the same
   `reset()`, so by reading, the plug-in should show the same fault after its lanes are reset.
   That was not run here.
   It should be fixed in `NoteDecider.h` at the source; then this workaround can go.

## Suite files copied into `wasm/dsp/src/` (instruments)

Copied byte for byte from commit `1cd7e887b1d386b6686973c1b4e52a6ad0c7d050`, GPL version 3.

| File here (under `wasm/dsp/`)      | Path in the source repository                             | Last changed        | sha256             |
| ---------------------------------- | --------------------------------------------------------- | ------------------- | ------------------ |
| `src/inst_SattariSliceTable.h`     | `core/include/sattari_audio_core/SattariSliceTable.h`     | 76529bcd 2026-07-23 | `bccb988fb46da4e1` |
| `src/inst_SattariRhythmPatterns.h` | `core/include/sattari_audio_core/SattariRhythmPatterns.h` | 59406f1c 2026-07-27 | `600174525eb87874` |

Adapted, not copied: the PolyBLEP oscillators and TPT low-pass of `SattariVoxSynthEngine.h`
(c8cec6c5 2026-08-07), in `src/inst_voices.h`.

## Voice tools (chat C1, 2026-12-26)

Nothing new was copied into this repository. Auto Pitch in the rack uses the files in the table
above, at the pinned commit `1cd7e887b1d386b6686973c1b4e52a6ad0c7d050`. The suite's vocal chain
(`plugins/royal-chain/`) was read at the same commit and nothing was taken from it.

## Amp-model code (chat C2, 2026-12-26)

Third-party code that plays a user's own amp model file (a ".nam" file), under `vendor/nam/`.
Copied byte for byte (261 files, each compared with its source after the copy). **Do not
edit them here.** It was downloaded by the coordinator after the owner's go-ahead, to
`songboard-web-thirdparty/nam-core` on this Mac; this chat downloaded nothing and ran none of
its scripts. Only `wasm/dsp/src/amp_model.cpp` includes it.

| Part                      | Source                                                                                                                                                                             | Commit                                                  | Licence                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nam/NAM/`, `nam/LICENSE` | NeuralAmpModelerCore, `https://github.com/sdatkinson/NeuralAmpModelerCore.git`, version 0.6.2                                                                                      | `c52bc01c510fefeb466b674a6f4441719f690177` (2026-12-10) | MIT (`nam/LICENSE`, Copyright (c) 2023 Steven Atkinson)                                                                                            |
| `nam/eigen/`              | Eigen, `https://gitlab.com/libeigen/eigen` (a submodule of the above)                                                                                                              | `bc3b39870ecb690a623a3f49149a358b95c5781d` (2025-11-08) | MPL-2.0 for the main (`nam/eigen/COPYING.MPL2`); four copied files carry other terms, listed below                                                 |
| `nam/nlohmann/json.hpp`   | JSON for Modern C++ 3.12.0, the single header as it sits in the above under `Dependencies/nlohmann/` (its `info.txt` gives `https://github.com/nlohmann/json/`, `single_include/`) | no commit recorded there                                | MIT, stated in the file's own header (`SPDX-License-Identifier: MIT`, Copyright 2013 - 2025 Niels Lohmann). No separate licence file came with it. |

All three are compatible with this project's AGPLv3. Eigen is always compiled with
`EIGEN_MPL2_ONLY` (`test/amp_model_objects.sh`), which makes any non-MPL2 Eigen module a compile error.

Eigen files copied that are not under MPL-2.0 alone (from their own headers):

| File (under `nam/eigen/`)                | Terms                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `Eigen/src/Core/arch/Default/BFloat16.h` | Apache-2.0 (The TensorFlow Authors); text in `nam/eigen/COPYING.APACHE` |
| `Eigen/src/Core/arch/Default/Half.h`     | MPL-2.0, with a part under a BSD-style notice kept in the file          |
| `Eigen/src/Core/util/MKL_support.h`      | BSD 3-clause (Intel); included by Eigen's Core, its MKL paths are off   |
| `Eigen/src/Geometry/AlignedBox.h`        | MPL-2.0, with one function under a BSD notice kept in the file          |

`unsupported/Eigen/FFT` (MPL-2.0) is included by `NAM/linear.cpp` and uses the kissfft
implementation written into Eigen (`src/FFT/kissfft_impl.h`, MPL-2.0); no FFTW, MKL or PocketFFT.
`COPYING.BSD`, `COPYING.MINPACK` and `COPYING.README` are Eigen's own notices, kept beside it.

### What was left out, and why

- **The example model files (`example_models/*.nam`) and example audio.** No licence is stated
  for them separately. They are used only as local test input, by path, and are not in this
  repository.
- **AudioDSPTools** (the other submodule, MIT, commit `0827c6c2fc0deced568536142ea86f189e0b98a1`):
  nothing in `NAM/` includes it, so none of it was copied.
- **The rest of Eigen** (21 MB): only the headers that `NAM/*.cpp` include on this Mac were
  copied (found with the compiler's own dependency listing), plus Eigen's `arch/SSE`,
  `arch/Default` and `arch/NEON` folders whole, because the WebAssembly build takes the SSE path
  through Emscripten. If another target wants a header that is not here, the build stops at the
  missing file; copy it from the same commit and add it below.
- The code's `tools/`, `docs/`, Python scripts, tests and build files.

### Files

"sha256" is the first 16 hex digits of the copied file. The path in the source is the same
path under `NAM/`, `Dependencies/eigen/` or `Dependencies/nlohmann/`.

Under `nam/` (the model code, its licence, and the JSON header):

| File                        | sha256             |
| --------------------------- | ------------------ |
| `LICENSE`                   | `ba9624e2138bc707` |
| `NAM/activations.cpp`       | `a9174076c6213e49` |
| `NAM/activations.h`         | `d380c46607b5477c` |
| `NAM/compiler.h`            | `1cdfb57ad9e1c2db` |
| `NAM/container.cpp`         | `f9a99d2ea669972b` |
| `NAM/container.h`           | `05ee668446aec882` |
| `NAM/conv1d.cpp`            | `b469995ae48ee5dd` |
| `NAM/conv1d.h`              | `f83be9e900d8fe61` |
| `NAM/convnet.cpp`           | `fe230d401cb6d0ef` |
| `NAM/convnet.h`             | `17d93db98d6cd30f` |
| `NAM/dsp.cpp`               | `5e2bb5af894cce4c` |
| `NAM/dsp.h`                 | `455f0127b3a9c811` |
| `NAM/film.h`                | `9224cec6b1ac0004` |
| `NAM/gating_activations.h`  | `e004bda49503acc2` |
| `NAM/get_dsp.cpp`           | `65bb47a31d74e89c` |
| `NAM/get_dsp.h`             | `71d3541bd88557a2` |
| `NAM/linear.cpp`            | `5ff51d15161ddb23` |
| `NAM/linear.h`              | `827f6dc57b2ca7e8` |
| `NAM/lstm.cpp`              | `aa1402eb3f724108` |
| `NAM/lstm.h`                | `4ad02a89648d3879` |
| `NAM/model_config.h`        | `2e7f351be30bfeb7` |
| `NAM/nam_file.cpp`          | `13b0753ae63f1407` |
| `NAM/nam_file.h`            | `30306e7089449362` |
| `NAM/registry.h`            | `3f4b740144843343` |
| `NAM/ring_buffer.cpp`       | `22a1632dd74ce598` |
| `NAM/ring_buffer.h`         | `c744059b31a0a3a3` |
| `NAM/sequential.cpp`        | `adbea1809278ea60` |
| `NAM/sequential.h`          | `91911b285d2827b8` |
| `NAM/slimmable.h`           | `85ff26eb0e801d24` |
| `NAM/util.cpp`              | `bbd218e646a98d75` |
| `NAM/util.h`                | `5da038587da22866` |
| `NAM/version.h`             | `88fbf36bc0ead23d` |
| `NAM/wav.cpp`               | `b0be7faee2f0ff14` |
| `NAM/wav.h`                 | `9cca592188d977fa` |
| `NAM/wavenet/a2_fast.cpp`   | `5d0cc7588c098092` |
| `NAM/wavenet/a2_fast.h`     | `3268bda1bf580af7` |
| `NAM/wavenet/detail.h`      | `dbf7d0cb418c2979` |
| `NAM/wavenet/model.cpp`     | `132897173dc3b947` |
| `NAM/wavenet/model.h`       | `af4bbf753a2131f9` |
| `NAM/wavenet/params.h`      | `687c0c6f2a01e453` |
| `NAM/wavenet/slimmable.cpp` | `2d7ae4eadc8a3463` |
| `NAM/wavenet/slimmable.h`   | `f9a6af84eca30271` |
| `nlohmann/json.hpp`         | `aaf127c04cb31c40` |

Under `nam/eigen/`:

| File                                                          | sha256             |
| ------------------------------------------------------------- | ------------------ |
| `COPYING.APACHE`                                              | `03379001a7b12a2e` |
| `COPYING.BSD`                                                 | `51928dce36213c53` |
| `COPYING.MINPACK`                                             | `c87b7f8ee88f6195` |
| `COPYING.MPL2`                                                | `66a3107d5ad6a058` |
| `COPYING.README`                                              | `db640ff2bd90c6ab` |
| `Eigen/Cholesky`                                              | `32d0599653c4b65e` |
| `Eigen/Core`                                                  | `267988e70f30e9a4` |
| `Eigen/Dense`                                                 | `5325c9d4d693e504` |
| `Eigen/Eigenvalues`                                           | `0cd7e9b9adf5f3d0` |
| `Eigen/Geometry`                                              | `f4bdc7e4677aa8a4` |
| `Eigen/Householder`                                           | `293192a50d46d08c` |
| `Eigen/Jacobi`                                                | `802de67dcc4fae0a` |
| `Eigen/LU`                                                    | `0f46a97cde7db69c` |
| `Eigen/QR`                                                    | `44f24570f93e9e4b` |
| `Eigen/SVD`                                                   | `6897eaae34d0e42e` |
| `Eigen/Version`                                               | `3bb04dc80ede8413` |
| `Eigen/src/Cholesky/InternalHeaderCheck.h`                    | `71a9fe57e1f9d7b6` |
| `Eigen/src/Cholesky/LDLT.h`                                   | `9c252a265b05b65e` |
| `Eigen/src/Cholesky/LLT.h`                                    | `b1652b57639abaef` |
| `Eigen/src/Core/ArithmeticSequence.h`                         | `7bdb3900384e698f` |
| `Eigen/src/Core/Array.h`                                      | `82cffd04f294e13c` |
| `Eigen/src/Core/ArrayBase.h`                                  | `9ae9c7b08f4576d2` |
| `Eigen/src/Core/ArrayWrapper.h`                               | `fe372559629e37d1` |
| `Eigen/src/Core/Assign.h`                                     | `e528b4a5acd3c393` |
| `Eigen/src/Core/AssignEvaluator.h`                            | `0bc0628e57f31765` |
| `Eigen/src/Core/BandMatrix.h`                                 | `b53c793ab55e1523` |
| `Eigen/src/Core/Block.h`                                      | `a1b18bd8002bb912` |
| `Eigen/src/Core/CommaInitializer.h`                           | `f7b94686c5d840ec` |
| `Eigen/src/Core/ConditionEstimator.h`                         | `cb30224e872c1f7c` |
| `Eigen/src/Core/CoreEvaluators.h`                             | `b272f58175f284b3` |
| `Eigen/src/Core/CoreIterators.h`                              | `ff41e2079e445d6f` |
| `Eigen/src/Core/CwiseBinaryOp.h`                              | `446600e133b56e81` |
| `Eigen/src/Core/CwiseNullaryOp.h`                             | `7964da7e8208b4fb` |
| `Eigen/src/Core/CwiseTernaryOp.h`                             | `576f0b5a214a2246` |
| `Eigen/src/Core/CwiseUnaryOp.h`                               | `cc3203b8a82fb0e2` |
| `Eigen/src/Core/CwiseUnaryView.h`                             | `f3703c07f0f1a20d` |
| `Eigen/src/Core/DenseBase.h`                                  | `dc55d471d588b439` |
| `Eigen/src/Core/DenseCoeffsBase.h`                            | `0f8e87b43b1a13fc` |
| `Eigen/src/Core/DenseStorage.h`                               | `67628a56b5a921f5` |
| `Eigen/src/Core/DeviceWrapper.h`                              | `bcc30dc1ebf41ad0` |
| `Eigen/src/Core/Diagonal.h`                                   | `13f6c8a3c7adc250` |
| `Eigen/src/Core/DiagonalMatrix.h`                             | `c8d97fdd127f5e2a` |
| `Eigen/src/Core/DiagonalProduct.h`                            | `f5a6596cb5f29e92` |
| `Eigen/src/Core/Dot.h`                                        | `0accdc0ad42e0d67` |
| `Eigen/src/Core/EigenBase.h`                                  | `7bfcc4471341248f` |
| `Eigen/src/Core/Fill.h`                                       | `9da7cc2eef7b2cd0` |
| `Eigen/src/Core/FindCoeff.h`                                  | `34a4d0e17e4b52e8` |
| `Eigen/src/Core/Fuzzy.h`                                      | `08728e99d0b8c2cc` |
| `Eigen/src/Core/GeneralProduct.h`                             | `5c25b07af27a2125` |
| `Eigen/src/Core/GenericPacketMath.h`                          | `2b14fc2078eade2b` |
| `Eigen/src/Core/GlobalFunctions.h`                            | `e8c1482827f0099d` |
| `Eigen/src/Core/IO.h`                                         | `be8a4110c48b9ea6` |
| `Eigen/src/Core/IndexedView.h`                                | `3f74a528c1f11d30` |
| `Eigen/src/Core/InnerProduct.h`                               | `a411232b298d3c4b` |
| `Eigen/src/Core/InternalHeaderCheck.h`                        | `47e7f47aae4fe6be` |
| `Eigen/src/Core/Inverse.h`                                    | `c8cb9bffd4535431` |
| `Eigen/src/Core/Map.h`                                        | `bcde8beebea10b01` |
| `Eigen/src/Core/MapBase.h`                                    | `2a15615343c1960d` |
| `Eigen/src/Core/MathFunctions.h`                              | `27a0902c477c96ca` |
| `Eigen/src/Core/MathFunctionsImpl.h`                          | `cb2ad503896dd6ca` |
| `Eigen/src/Core/Matrix.h`                                     | `af718890096678d1` |
| `Eigen/src/Core/MatrixBase.h`                                 | `289cc76452bbca6b` |
| `Eigen/src/Core/NestByValue.h`                                | `2f65c168e54ca8f8` |
| `Eigen/src/Core/NoAlias.h`                                    | `feea147b1b377e22` |
| `Eigen/src/Core/NumTraits.h`                                  | `80fdf1ec00d4532d` |
| `Eigen/src/Core/PartialReduxEvaluator.h`                      | `7b666bf21a96693c` |
| `Eigen/src/Core/PermutationMatrix.h`                          | `516691491d5b867a` |
| `Eigen/src/Core/PlainObjectBase.h`                            | `a43499d94e7b36ea` |
| `Eigen/src/Core/Product.h`                                    | `eacd42409a968c83` |
| `Eigen/src/Core/ProductEvaluators.h`                          | `a544710b6d810216` |
| `Eigen/src/Core/Random.h`                                     | `43daa8714c18e988` |
| `Eigen/src/Core/RandomImpl.h`                                 | `e682747768f98b03` |
| `Eigen/src/Core/RealView.h`                                   | `77dbcb28aacb4649` |
| `Eigen/src/Core/Redux.h`                                      | `5a470b786f9d69d9` |
| `Eigen/src/Core/Ref.h`                                        | `99a3606bc4b7113d` |
| `Eigen/src/Core/Replicate.h`                                  | `34675084927dabdf` |
| `Eigen/src/Core/Reshaped.h`                                   | `06e0d85e6d91e5b8` |
| `Eigen/src/Core/ReturnByValue.h`                              | `219326566bfc3e6d` |
| `Eigen/src/Core/Reverse.h`                                    | `35f8ba87d0e42c05` |
| `Eigen/src/Core/Select.h`                                     | `383ccb58f1f886a8` |
| `Eigen/src/Core/SelfAdjointView.h`                            | `81bf299b4f1d4e12` |
| `Eigen/src/Core/SelfCwiseBinaryOp.h`                          | `9c82655a8667ac6e` |
| `Eigen/src/Core/SkewSymmetricMatrix3.h`                       | `f8e2b5d74e334ac8` |
| `Eigen/src/Core/Solve.h`                                      | `485b8d9ec26eb628` |
| `Eigen/src/Core/SolveTriangular.h`                            | `46396db9db9f1a5e` |
| `Eigen/src/Core/SolverBase.h`                                 | `2e8e576fd9b24e7d` |
| `Eigen/src/Core/StableNorm.h`                                 | `15293bfe200748b8` |
| `Eigen/src/Core/StlIterators.h`                               | `c83eb8f0107f5d28` |
| `Eigen/src/Core/Stride.h`                                     | `da150173f6c9fee6` |
| `Eigen/src/Core/Swap.h`                                       | `3fe5cafd7e1ad3ae` |
| `Eigen/src/Core/Transpose.h`                                  | `23a020cbb7342f57` |
| `Eigen/src/Core/Transpositions.h`                             | `9be3aa809645ec0a` |
| `Eigen/src/Core/TriangularMatrix.h`                           | `6b51306f6fe363d9` |
| `Eigen/src/Core/VectorBlock.h`                                | `df5d6f252c70a6b5` |
| `Eigen/src/Core/VectorwiseOp.h`                               | `dadd0201cae41969` |
| `Eigen/src/Core/Visitor.h`                                    | `ceb4159fdc757a60` |
| `Eigen/src/Core/arch/Default/BFloat16.h`                      | `6e1983203d85f487` |
| `Eigen/src/Core/arch/Default/ConjHelper.h`                    | `3d9ebaa131cf7035` |
| `Eigen/src/Core/arch/Default/GenericPacketMathFunctions.h`    | `d4a9b44c130f05f7` |
| `Eigen/src/Core/arch/Default/GenericPacketMathFunctionsFwd.h` | `ad9e6f638df964dd` |
| `Eigen/src/Core/arch/Default/Half.h`                          | `6aef8811305cb4ed` |
| `Eigen/src/Core/arch/Default/Settings.h`                      | `d827e0889cf6d0bf` |
| `Eigen/src/Core/arch/NEON/Complex.h`                          | `2ad3f8027c1c2a11` |
| `Eigen/src/Core/arch/NEON/GeneralBlockPanelKernel.h`          | `09d21465c0546603` |
| `Eigen/src/Core/arch/NEON/MathFunctions.h`                    | `000c8d75abbd5b90` |
| `Eigen/src/Core/arch/NEON/PacketMath.h`                       | `41f22358ac91a369` |
| `Eigen/src/Core/arch/NEON/TypeCasting.h`                      | `568e521d83bbd419` |
| `Eigen/src/Core/arch/NEON/UnaryFunctors.h`                    | `65c5ebbd55d34848` |
| `Eigen/src/Core/arch/SSE/Complex.h`                           | `757c712584dcee73` |
| `Eigen/src/Core/arch/SSE/MathFunctions.h`                     | `23f5658cd7866c71` |
| `Eigen/src/Core/arch/SSE/PacketMath.h`                        | `573f3d4a218cc909` |
| `Eigen/src/Core/arch/SSE/Reductions.h`                        | `5daa3b374d8826b6` |
| `Eigen/src/Core/arch/SSE/TypeCasting.h`                       | `68dd208b715e51ba` |
| `Eigen/src/Core/functors/AssignmentFunctors.h`                | `7dcb881c40ef0b2d` |
| `Eigen/src/Core/functors/BinaryFunctors.h`                    | `7d0af835ce7c242f` |
| `Eigen/src/Core/functors/NullaryFunctors.h`                   | `c4b71b4e7aca3cba` |
| `Eigen/src/Core/functors/StlFunctors.h`                       | `ea2e03a15a2fa0f0` |
| `Eigen/src/Core/functors/TernaryFunctors.h`                   | `1dfb135af8b48dda` |
| `Eigen/src/Core/functors/UnaryFunctors.h`                     | `353a890c567cf3ea` |
| `Eigen/src/Core/products/GeneralBlockPanelKernel.h`           | `92cd0888411b442a` |
| `Eigen/src/Core/products/GeneralMatrixMatrix.h`               | `ea6c717c19094881` |
| `Eigen/src/Core/products/GeneralMatrixMatrixTriangular.h`     | `07012e7b087e8abb` |
| `Eigen/src/Core/products/GeneralMatrixVector.h`               | `f6586e9fe134f462` |
| `Eigen/src/Core/products/Parallelizer.h`                      | `a629cd12bda4d47a` |
| `Eigen/src/Core/products/SelfadjointMatrixMatrix.h`           | `095d777d55b4272d` |
| `Eigen/src/Core/products/SelfadjointMatrixVector.h`           | `29ce0a845ad4fa45` |
| `Eigen/src/Core/products/SelfadjointProduct.h`                | `7a9f44350f955078` |
| `Eigen/src/Core/products/SelfadjointRank2Update.h`            | `b7a4e012084c1546` |
| `Eigen/src/Core/products/TriangularMatrixMatrix.h`            | `1169d4231bf26d77` |
| `Eigen/src/Core/products/TriangularMatrixVector.h`            | `98f2e14661f035e9` |
| `Eigen/src/Core/products/TriangularSolverMatrix.h`            | `8a4bdfc4274f3a83` |
| `Eigen/src/Core/products/TriangularSolverVector.h`            | `05a4eae5215a890d` |
| `Eigen/src/Core/util/Assert.h`                                | `99ce6b5dc49c4f52` |
| `Eigen/src/Core/util/BlasUtil.h`                              | `a945febfd77268e1` |
| `Eigen/src/Core/util/ConfigureVectorization.h`                | `69a980d9dbe682d4` |
| `Eigen/src/Core/util/Constants.h`                             | `aa12efe947899162` |
| `Eigen/src/Core/util/DisableStupidWarnings.h`                 | `12ac7e06cfbcc65b` |
| `Eigen/src/Core/util/EmulateArray.h`                          | `aa1b534fe1ad2650` |
| `Eigen/src/Core/util/ForwardDeclarations.h`                   | `775f43beb4332540` |
| `Eigen/src/Core/util/IndexedViewHelper.h`                     | `fe8bb502e2b5cd69` |
| `Eigen/src/Core/util/IntegralConstant.h`                      | `0d21e61574dfdf0d` |
| `Eigen/src/Core/util/MKL_support.h`                           | `5dba2a1cbf645e81` |
| `Eigen/src/Core/util/Macros.h`                                | `11b6bb8f172be235` |
| `Eigen/src/Core/util/Memory.h`                                | `6aad7ab94ffe16d6` |
| `Eigen/src/Core/util/Meta.h`                                  | `631fb371c18c62a7` |
| `Eigen/src/Core/util/MoreMeta.h`                              | `6d2815ac3ff5f6e7` |
| `Eigen/src/Core/util/ReenableStupidWarnings.h`                | `8a5cb605b24185f1` |
| `Eigen/src/Core/util/ReshapedHelper.h`                        | `f240d35dcffcf8bf` |
| `Eigen/src/Core/util/Serializer.h`                            | `89e728e2f5312c82` |
| `Eigen/src/Core/util/StaticAssert.h`                          | `2e8295703b5a3181` |
| `Eigen/src/Core/util/SymbolicIndex.h`                         | `02c66ad22f174692` |
| `Eigen/src/Core/util/XprHelper.h`                             | `cca20df69de08c3e` |
| `Eigen/src/Eigenvalues/ComplexEigenSolver.h`                  | `4009b82edc1ca6d5` |
| `Eigen/src/Eigenvalues/ComplexSchur.h`                        | `bb02962de580ce5d` |
| `Eigen/src/Eigenvalues/EigenSolver.h`                         | `65dccdded8e068bc` |
| `Eigen/src/Eigenvalues/GeneralizedEigenSolver.h`              | `54167fb5c7a1bd92` |
| `Eigen/src/Eigenvalues/GeneralizedSelfAdjointEigenSolver.h`   | `cd820dabd3ad8cf8` |
| `Eigen/src/Eigenvalues/HessenbergDecomposition.h`             | `c88de831da305323` |
| `Eigen/src/Eigenvalues/InternalHeaderCheck.h`                 | `6f2ccbf8f8dc9f66` |
| `Eigen/src/Eigenvalues/MatrixBaseEigenvalues.h`               | `14879bf81198929c` |
| `Eigen/src/Eigenvalues/RealQZ.h`                              | `35904d0cb602a9b1` |
| `Eigen/src/Eigenvalues/RealSchur.h`                           | `319328869eceede3` |
| `Eigen/src/Eigenvalues/SelfAdjointEigenSolver.h`              | `f7f7c8dc2f3fdee1` |
| `Eigen/src/Eigenvalues/Tridiagonalization.h`                  | `ea5a6f0ffe9a1a99` |
| `Eigen/src/Geometry/AlignedBox.h`                             | `1249e7e037e5c849` |
| `Eigen/src/Geometry/AngleAxis.h`                              | `61a5a83fef8b28a7` |
| `Eigen/src/Geometry/EulerAngles.h`                            | `7fd755c972d60578` |
| `Eigen/src/Geometry/Homogeneous.h`                            | `22ddcb9a8dcf9459` |
| `Eigen/src/Geometry/Hyperplane.h`                             | `ce4940e0debae569` |
| `Eigen/src/Geometry/InternalHeaderCheck.h`                    | `aa2bd7d0b950761d` |
| `Eigen/src/Geometry/OrthoMethods.h`                           | `d31f2f2760a19560` |
| `Eigen/src/Geometry/ParametrizedLine.h`                       | `a736a0e5d41965e7` |
| `Eigen/src/Geometry/Quaternion.h`                             | `647bee175ef29e4b` |
| `Eigen/src/Geometry/Rotation2D.h`                             | `4af5c35e96a3211f` |
| `Eigen/src/Geometry/RotationBase.h`                           | `8e12ca50334fe114` |
| `Eigen/src/Geometry/Scaling.h`                                | `078a7a9c32aeb5d0` |
| `Eigen/src/Geometry/Transform.h`                              | `4118579a142449a7` |
| `Eigen/src/Geometry/Translation.h`                            | `5f782d578ae09903` |
| `Eigen/src/Geometry/Umeyama.h`                                | `f844b33d40afbd0c` |
| `Eigen/src/Geometry/arch/Geometry_SIMD.h`                     | `5d179a27a6e8d090` |
| `Eigen/src/Householder/BlockHouseholder.h`                    | `bbdbd63adae7aaee` |
| `Eigen/src/Householder/Householder.h`                         | `11b496964a44d35c` |
| `Eigen/src/Householder/HouseholderSequence.h`                 | `ee85a93e256353ed` |
| `Eigen/src/Householder/InternalHeaderCheck.h`                 | `0cd4c48a96edf192` |
| `Eigen/src/Jacobi/InternalHeaderCheck.h`                      | `5bb69a50d71f7b38` |
| `Eigen/src/Jacobi/Jacobi.h`                                   | `a223c0dab8e9846f` |
| `Eigen/src/LU/Determinant.h`                                  | `13372af0466abfa2` |
| `Eigen/src/LU/FullPivLU.h`                                    | `04bdd4b486e1ed65` |
| `Eigen/src/LU/InternalHeaderCheck.h`                          | `f507d98a6d48ce04` |
| `Eigen/src/LU/InverseImpl.h`                                  | `aed6c7bcd06c6c9a` |
| `Eigen/src/LU/PartialPivLU.h`                                 | `feb8b2ca26a2ec3d` |
| `Eigen/src/LU/arch/InverseSize4.h`                            | `619dfeab1fb47d95` |
| `Eigen/src/QR/ColPivHouseholderQR.h`                          | `a1ddca814167fde3` |
| `Eigen/src/QR/CompleteOrthogonalDecomposition.h`              | `11cf25f7ed2db758` |
| `Eigen/src/QR/FullPivHouseholderQR.h`                         | `517aced22bc1c84a` |
| `Eigen/src/QR/HouseholderQR.h`                                | `841479807a28d4c4` |
| `Eigen/src/QR/InternalHeaderCheck.h`                          | `d46420fd879bd538` |
| `Eigen/src/SVD/BDCSVD.h`                                      | `0ea2d9c0289653b8` |
| `Eigen/src/SVD/InternalHeaderCheck.h`                         | `747f34a8eb81689c` |
| `Eigen/src/SVD/JacobiSVD.h`                                   | `c88660f406eccf2c` |
| `Eigen/src/SVD/SVDBase.h`                                     | `99eba5deaa034775` |
| `Eigen/src/SVD/UpperBidiagonalization.h`                      | `4ab3a9c6f4bdf791` |
| `Eigen/src/misc/Image.h`                                      | `3f55e8f5a048a984` |
| `Eigen/src/misc/InternalHeaderCheck.h`                        | `47e7f47aae4fe6be` |
| `Eigen/src/misc/Kernel.h`                                     | `b897c8b693a4c8ce` |
| `Eigen/src/misc/RealSvd2x2.h`                                 | `050e1016e88e2e50` |
| `Eigen/src/plugins/ArrayCwiseBinaryOps.inc`                   | `dcb4c440b9016607` |
| `Eigen/src/plugins/ArrayCwiseUnaryOps.inc`                    | `aca73293654b35c5` |
| `Eigen/src/plugins/BlockMethods.inc`                          | `858c01172c214448` |
| `Eigen/src/plugins/CommonCwiseBinaryOps.inc`                  | `49e1963fb8eb60f6` |
| `Eigen/src/plugins/CommonCwiseUnaryOps.inc`                   | `a2b7cf3dd3b91f57` |
| `Eigen/src/plugins/IndexedViewMethods.inc`                    | `a3df8689c729b8a5` |
| `Eigen/src/plugins/MatrixCwiseBinaryOps.inc`                  | `1d2466e50d5167bd` |
| `Eigen/src/plugins/MatrixCwiseUnaryOps.inc`                   | `531d5ee49de6dace` |
| `Eigen/src/plugins/ReshapedMethods.inc`                       | `4e40e72b23857aff` |
| `unsupported/Eigen/FFT`                                       | `63d0fa615248291e` |
| `unsupported/Eigen/src/FFT/InternalHeaderCheck.h`             | `684d28eb7a1f275e` |
| `unsupported/Eigen/src/FFT/kissfft_impl.h`                    | `0ca4dc01f1246b9e` |

## Rubber Band Library (chat E1, live mixing, 2026-12-26)

Not from the plug-in suite. Used only by the song player of live mixing (`wasm/dsp/src/deck_*`),
which is built on its own (`wasm/dsp/test/deck_build.sh`) and is not part of the engine's build.

|               |                                                                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder here   | `vendor/rubberband/` (75 files: `COPYING`, `rubberband/`, `src/`), plus `SOURCE.md`                                                                                          |
| What          | Rubber Band Library 3.3.0, Particular Programs Ltd                                                                                                                           |
| Copied from   | `StemDeck-iPhone/third_party/rubberband` on this Mac; that repository was at `76ac41b`                                                                                       |
| Licence       | GNU GPL version 2 or any later version (`vendor/rubberband/COPYING`); a commercial licence is sold separately                                                                |
| Edited        | Nothing. Left out: `src/jni/`, `src/test/`, `src/rubberband-c.cpp`, `single/`                                                                                                |
| Wrapper fixes | In `wasm/dsp/src/deck_rubberband.cpp`: built-in FFT and plain sine and cosine on every platform; a memory pool behind the library's `malloc` and `free`                      |
| Open          | The licence point: a browser build that contains this is distribution under the GPL. The owner has not yet confirmed it against the studio's AGPLv3. Nothing ships it today. |

Details and the checksum of the copy: `vendor/rubberband/SOURCE.md`.
