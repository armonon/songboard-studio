#!/bin/bash
# Native build of the engine and its checks, with the system clang. No downloads.
#   wasm/engine/build-native.sh          build and run the checks
#   wasm/engine/build-native.sh build    build only
# -ffp-contract=off: WebAssembly cannot fuse a multiply and an add, so the native build must
# not either, or the two would not match (docs/web-daw/PHASE0.md, 3.5).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/native
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -I../dsp/include -I../dsp/vendor -I../dsp/src)
SOURCES=(src/sat_engine.cpp ../dsp/src/sat_tuner.cpp ../dsp/src/sat_drums.cpp ../dsp/src/inst_rack.cpp ../dsp/src/inst_slices.cpp ../dsp/src/fx_rack.cpp)
clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/engine_check.cpp -o build/native/engine_check
if [ -f test/engine_render.cpp ]; then
  clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/engine_render.cpp -o build/native/engine_render
fi
if [ "${1:-check}" != "build" ]; then ./build/native/engine_check; fi
