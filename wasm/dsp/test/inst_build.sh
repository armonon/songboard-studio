#!/bin/bash
# Builds the instruments on their own (they are not yet part of the engine's build).
#   wasm/dsp/test/inst_build.sh          build natively and run the checks
#   wasm/dsp/test/inst_build.sh build    native build only
#   wasm/dsp/test/inst_build.sh wasm     WebAssembly (needs: source ~/emsdk/emsdk_env.sh);
#                                        the result is copied to src/studio-next/instruments/
# -ffp-contract=off for the same reason as the engine (docs/web-daw/PHASE0.md, 3.5).
set -euo pipefail
cd "$(dirname "$0")/.."
SOURCES=(src/inst_rack.cpp src/inst_slices.cpp)
if [ "${1:-check}" = "wasm" ]; then
  if ! command -v em++ >/dev/null 2>&1; then
    echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
    exit 3
  fi
  mkdir -p build/wasm
  EXPORTS=$(printf '_sat_inst_%s,' abi_version create prepare command process latency get reset destroy \
    source_alloc source_free kit_sound buffer_create buffer_destroy)
  EXPORTS+=$(printf '_sat_slices_%s,' create destroy detect sensitivity add move remove count at strength)
  em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -Ivendor "${SOURCES[@]}" \
    --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
    -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=134217728 \
    -sEXPORTED_FUNCTIONS="${EXPORTS%,}" \
    -o build/wasm/sattari-inst.wasm
  cp build/wasm/sattari-inst.wasm ../../src/studio-next/instruments/sattari-inst.wasm
  shasum -a 256 build/wasm/sattari-inst.wasm
  ls -l build/wasm/sattari-inst.wasm
  exit 0
fi
mkdir -p build/native
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -Ivendor -Isrc)
clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/inst_check.cpp -o build/native/inst_check
clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/inst_render.cpp -o build/native/inst_render
if [ "${1:-check}" != "build" ]; then ./build/native/inst_check; fi
