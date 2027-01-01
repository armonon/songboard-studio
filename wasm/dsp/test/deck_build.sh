#!/bin/bash
# Builds the song player of live mixing on its own (it is not part of the engine's build).
#   wasm/dsp/test/deck_build.sh          build natively and run the checks
#   wasm/dsp/test/deck_build.sh build    native build only
#   wasm/dsp/test/deck_build.sh compare  native against WebAssembly, and the cost in WebAssembly
#   wasm/dsp/test/deck_build.sh wasm     WebAssembly (needs: source ~/emsdk/emsdk_env.sh);
#                                        the result is copied to src/studio-next/live/
# -ffp-contract=off for the same reason as the engine (docs/web-daw/PHASE0.md, 3.5).
# Rubber Band is compiled as its own unit with exceptions left on: its code has throw in it,
# for running out of memory at set-up. The player's own code is built without.
set -uo pipefail
set -e
cd "$(dirname "$0")/.."
if [ "${1:-check}" = "wasm" ]; then
  if ! command -v em++ >/dev/null 2>&1; then
    echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
    exit 3
  fi
  mkdir -p build/wasm
  EXPORTS=$(printf '_sat_deck_%s,' abi_version create prepare source_alloc map_set command process get \
    latency reset destroy buffer_create buffer_destroy)
  em++ -std=c++17 -O3 -msimd128 -w -c src/deck_rubberband.cpp -o build/wasm/deck_rubberband.o
  em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra -c src/deck_player.cpp -o build/wasm/deck_player.o
  em++ -O3 build/wasm/deck_rubberband.o build/wasm/deck_player.o \
    --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
    -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=${DECK_MEMORY:-268435456} \
    -sEXPORTED_FUNCTIONS="${EXPORTS%,}" \
    -o build/wasm/sattari-deck.wasm
  mkdir -p ../../src/studio-next/live
  cp build/wasm/sattari-deck.wasm ../../src/studio-next/live/sattari-deck.wasm
  shasum -a 256 build/wasm/sattari-deck.wasm
  ls -l build/wasm/sattari-deck.wasm
  exit 0
fi
mkdir -p build/native
FLAGS=(-std=c++17 -O2 -ffp-contract=off -Wall -Wextra)
clang++ -std=c++17 -O2 -ffp-contract=off -w -c src/deck_rubberband.cpp -o build/native/deck_rubberband.o
clang++ "${FLAGS[@]}" -fno-exceptions -fno-rtti -c src/deck_player.cpp -o build/native/deck_player.o
clang++ "${FLAGS[@]}" build/native/deck_rubberband.o build/native/deck_player.o test/deck_check.cpp -o build/native/deck_check
clang++ "${FLAGS[@]}" build/native/deck_rubberband.o build/native/deck_player.o test/deck_render.cpp -o build/native/deck_render
if [ "${1:-check}" = "compare" ]; then
  # Native against WebAssembly. Needs the wasm build (deck_build.sh wasm) first.
  OUT=$(mktemp -d)
  ./build/native/deck_render "$OUT"
  node test/deck_compare.mjs "$OUT"; CODE=$?
  rm -rf "$OUT"
  exit $CODE
fi
if [ "${1:-check}" != "build" ]; then ./build/native/deck_check; fi
