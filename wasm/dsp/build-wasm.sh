#!/bin/bash
# WebAssembly build of the C interface with Emscripten.
#
# First run 2026-12-25 with Emscripten 7.0.5 (emsdk at ~/emsdk): it built unchanged.
# The result is copied to src/studio-dsp/sattari-dsp.wasm, which is committed so the bench page
# works without a compiler. Rebuild and commit it whenever wasm/dsp changes.
#
# What the flags are for:
#   -msimd128                 SIMD
#   -fno-exceptions -fno-rtti no exceptions (an allocation failure aborts instead of throwing)
#   -sFILESYSTEM=0            no file system
#   -sALLOW_MEMORY_GROWTH=0   fixed memory, so the audio thread never sees the memory move
#   -sINITIAL_MEMORY          32 MB: one tuner asks for 6.7 MB at prepare (measured natively)
#   --no-entry + -sSTANDALONE_WASM
#                             a plain .wasm with no JavaScript glue, which an AudioWorklet can
#                             instantiate from a module the page compiled
#   no -pthread               single thread; no SharedArrayBuffer, no cross-origin isolation
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v em++ >/dev/null 2>&1; then
  echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
  echo "Nothing was downloaded and nothing was built." >&2
  exit 3
fi
mkdir -p build/wasm
EXPORTS='_sat_dsp_abi_version,_sat_tuner_create,_sat_tuner_prepare,_sat_tuner_set_param,_sat_tuner_process,_sat_tuner_latency,_sat_tuner_get,_sat_tuner_reset,_sat_tuner_destroy,_sat_drums_create,_sat_drums_prepare,_sat_drums_set_param,_sat_drums_process,_sat_drums_latency,_sat_drums_get,_sat_drums_reset,_sat_drums_destroy,_sat_buffer_create,_sat_buffer_destroy'
em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra \
  -Iinclude -Ivendor src/sat_tuner.cpp src/sat_drums.cpp \
  --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=33554432 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -o build/wasm/sattari-dsp.wasm
em++ --version | head -1 > build/wasm/toolchain.txt
shasum -a 256 build/wasm/sattari-dsp.wasm | tee -a build/wasm/toolchain.txt
cp build/wasm/sattari-dsp.wasm ../../src/studio-dsp/sattari-dsp.wasm
ls -l ../../src/studio-dsp/sattari-dsp.wasm
