#!/bin/bash
# WebAssembly build of the analysis. The result is copied to src/studio-next/analysis/, which
# is committed. Memory grows: a whole song is copied in, and it runs in a Worker.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v em++ >/dev/null 2>&1; then
  echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
  exit 3
fi
mkdir -p build/wasm
em++ -std=c++17 -O3 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -Isrc \
  src/analysis.cpp --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=2147483648 -sABORTING_MALLOC=0 \
  -sEXPORTED_FUNCTIONS=_sat_analysis_abi,_sat_analysis_run,_malloc,_free \
  -o build/wasm/sattari-analysis.wasm
mkdir -p ../../src/studio-next/analysis
cp build/wasm/sattari-analysis.wasm ../../src/studio-next/analysis/sattari-analysis.wasm
ls -l ../../src/studio-next/analysis/sattari-analysis.wasm
