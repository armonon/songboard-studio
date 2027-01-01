# Third-party parts of the Songboard studio build

**A proposal for the owner, not legal advice. Nothing is published.** The studio build is proposed
to be licensed under the GNU Affero General Public License, version 3 (LICENSE.txt). The parts
below keep their own licences. `scripts/gates-web/bundle-report.mjs` fails if a package in the
build is missing from this list. The built NOTICE.txt ends with each package's licence file.

## Our own code, under other terms inside the build

| Part                                                                                                       | Licence                                                          |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Sattari DSP engine headers (`wasm/dsp/vendor/`, commit in PROVENANCE.md), compiled into both `.wasm` files | GPL version 3 (GPLv3 section 13 allows combining it with AGPLv3) |

## Compiled into sattari-fx-models.wasm (amp models), from `wasm/dsp/vendor/nam/`

| Part                                                                                            | Licence                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| NeuralAmpModelerCore 0.6.2 (github.com/sdatkinson/NeuralAmpModelerCore, commit c52bc01c)        | MIT, Copyright (c) 2023 Steven Atkinson                                     |
| Eigen (gitlab.com/libeigen/eigen, commit bc3b3987), used unmodified, built with EIGEN_MPL2_ONLY | MPL-2.0; two headers carry Apache-2.0 and BSD-style notices (PROVENANCE.md) |
| JSON for Modern C++ 3.12.0 (github.com/nlohmann/json)                                           | MIT, Copyright (c) 2013 - 2025 Niels Lohmann                                |

## npm packages

| Package                    | Version               | Licence                                                           |
| -------------------------- | --------------------- | ----------------------------------------------------------------- |
| @huggingface/transformers  | 4.3.0                 | Apache-2.0                                                        |
| automation-events          | 7.1.19                | MIT                                                               |
| cookie                     | 1.1.1                 | MIT                                                               |
| demucs-web                 | 1.0.2                 | MIT                                                               |
| fflate                     | 0.8.3                 | MIT                                                               |
| invariant                  | 2.2.4                 | MIT                                                               |
| lucide-react               | 0.468.0               | ISC                                                               |
| mediabunny                 | 1.59.1                | MPL-2.0 (used unmodified; source: github.com/Vanilagy/mediabunny) |
| mp4-muxer                  | 5.2.2                 | MIT                                                               |
| onnxruntime-common         | 1.31.0-dev            | MIT, Copyright (c) Microsoft Corporation                          |
| onnxruntime-web            | 1.30.0 and 1.31.0-dev | MIT, Copyright (c) Microsoft Corporation                          |
| react                      | 18.3.1                | MIT                                                               |
| react-dom                  | 18.3.1                | MIT                                                               |
| react-fast-compare         | 3.2.2                 | MIT                                                               |
| react-helmet-async         | 2.0.5                 | Apache-2.0                                                        |
| react-router               | 7.18.7                | MIT                                                               |
| react-router-dom           | 7.18.7                | MIT                                                               |
| scheduler                  | 0.23.2                | MIT                                                               |
| set-cookie-parser          | 2.7.2                 | MIT                                                               |
| shallowequal               | 1.1.0                 | MIT                                                               |
| standardized-audio-context | 25.3.77               | MIT                                                               |
| tone                       | 15.1.22               | MIT                                                               |
| tslib                      | 2.8.1                 | 0BSD                                                              |

## Vendored JavaScript

| Part                                                                                                                                                 | Licence  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| lamejs 1.2.7 (`src/studio-next/export/vendor/lamejs/`, a port of LAME 3.98; github.com/shijinyu/lamejs), used unmodified, loaded only for MP3 export | LGPL-3.0 |

## Compiled into the .wasm files by the toolchain

| Part                                                 | Licence                         |
| ---------------------------------------------------- | ------------------------------- |
| Emscripten 7.0.5 runtime and system libraries (musl) | MIT                             |
| LLVM libc++ and compiler-rt                          | Apache-2.0 with LLVM exceptions |

## Downloaded by the browser at run time, not part of the build

| Part                                                        | Licence as stated by its source        |
| ----------------------------------------------------------- | -------------------------------------- |
| HTDemucs model (Meta), ONNX conversion by timcsy            | MIT                                    |
| Whisper tiny.en weights (OpenAI), ONNX conversion by Xenova | MIT (weights), Apache-2.0 (conversion) |

## Fonts, pictures and audio

| File                                              | Licence                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| fonts/inter.woff2 (Inter)                         | SIL OFL 1.1 (text below). Copyright 2016 The Inter Project Authors, as the font file itself says. |
| fonts/sora.woff2 (Sora)                           | SIL OFL 1.1 (text below). Copyright 2019 The Sora Project Authors, as the font file itself says.  |
| images/stemdeck/, images/sattari-app/ (app icons) | ours                                                                                              |

## Unknown: settle before publishing

1. **src/utils/abletonExport/templates/\*.xml** (not in the online beta, by the owner's decision of
   2026-12-27): saved by Ableton Live 12.1d1 on a stranger's Mac; where they came from is not
   recorded. The live site's export uses them.
2. **audio/sattari-practice-demo.wav** (not in the online beta): no record of who made or recorded it.
3. **ONNX Runtime's compiled .wasm** (not in the online beta) contains further third-party code. Its
   ThirdPartyNotices.txt is not in the npm package and is not included here.
4. **Stem separation model** (not in the online beta): the licence of the weights says nothing about
   rights in the music they were trained on (plan section 9, item 4).

## Live song player

Rubber Band Library 3.3.0, GPL v2 or later, compiled into sattari-deck.wasm.
Source, licence and attribution in wasm/dsp/vendor/rubberband/ (COPYING and SOURCE.md).
Build with bash wasm/dsp/test/deck_build.sh wasm.
