#!/bin/bash
# Native build of the effect rack and its checks, with the system clang. No downloads.
#   wasm/dsp/test/fx_build_native.sh          build and run the checks
#   wasm/dsp/test/fx_build_native.sh build    build only
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/fx
# -fno-unroll-loops: Apple clang at -O2 miscompiles the three-step loop in the premier engine's
# NoteDecider::step once it unrolls it (it keeps the smaller pitch jump), so native and
# WebAssembly differed on one recording. See docs/web-daw/status/C1-voice.md.
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-unroll-loops -fno-exceptions -fno-rtti -Wall -Wextra -Wshadow -Isrc -Ivendor -DSAT_RACK_WITH_MODEL)
# The amp-model code (third-party, exceptions on) is built apart and linked in.
source test/amp_model_objects.sh
amp_model_objects build/fx/model clang++ -O2 -ffp-contract=off
clang++ "${FLAGS[@]}" -c src/fx_rack.cpp -o build/fx/fx_rack.o
RACK=(build/fx/fx_rack.o "${AMP_MODEL_OBJECTS[@]}")
clang++ "${FLAGS[@]}" "${RACK[@]}" test/fx_render.cpp -o build/fx/fx_render
clang++ "${FLAGS[@]}" "${RACK[@]}" test/fx_check.cpp -o build/fx/fx_check
clang++ "${FLAGS[@]}" "${RACK[@]}" test/fx_switch_check.cpp -o build/fx/fx_switch_check
if [ "${1:-check}" != "build" ]; then ./build/fx/fx_check; ./build/fx/fx_switch_check; fi
