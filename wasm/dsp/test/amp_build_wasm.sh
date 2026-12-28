#!/bin/bash
# WebAssembly build of the guitar amp and cabinet alone, with Emscripten, for the comparison
# with the native build (amp_compare.mjs). A local script of chat C2.
#   source ~/emsdk/emsdk_env.sh && wasm/dsp/test/amp_build_wasm.sh
# The result stays in wasm/dsp/build/amp/ (not committed): in the product the two modules are
# compiled into the engine with the rest of the rack. Flags as in fx_build_wasm.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v em++ >/dev/null 2>&1; then
  echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
  echo "Nothing was downloaded and nothing was built." >&2
  exit 3
fi
mkdir -p build/amp
EXPORTS='_sat_amp_create,_sat_amp_prepare,_sat_amp_set_param,_sat_amp_set_bypass,_sat_amp_process,_sat_amp_latency,_sat_amp_reset,_sat_amp_destroy,_sat_amp_catalog_json,_malloc,_free'
em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra -Wshadow \
  -Isrc src/amp_rack.cpp \
  --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=16777216 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -o build/amp/sattari-amp.wasm
shasum -a 256 build/amp/sattari-amp.wasm
ls -l build/amp/sattari-amp.wasm
