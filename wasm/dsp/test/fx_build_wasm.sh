#!/bin/bash
# WebAssembly build of the effect rack alone, with Emscripten. A local script of chat A2: the
# shared build scripts belong to the coordinator.
#   source ~/emsdk/emsdk_env.sh && wasm/dsp/test/fx_build_wasm.sh
# The result is copied to src/studio-next/fx/sattari-fx.wasm, which is committed so the bench
# page works without a compiler. Rebuild and commit it whenever wasm/dsp/src/fx_* changes.
# Flags as in wasm/dsp/build-wasm.sh. Memory: fixed 64 MB (one echo takes about 1.8 MB, one Auto Pitch
# about 3.8 MB; measured: 8 Auto Pitch fit in 32 MB).
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v em++ >/dev/null 2>&1; then
  echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
  echo "Nothing was downloaded and nothing was built." >&2
  exit 3
fi
mkdir -p build/fx
EXPORTS='_sat_rack_create,_sat_rack_prepare,_sat_rack_set_param,_sat_rack_set_bypass,_sat_rack_set_transport,_sat_rack_process,_sat_rack_latency,_sat_rack_get,_sat_rack_reset,_sat_rack_destroy,_sat_rack_catalog_json,_sat_model_load,_sat_model_build,_sat_model_free,_sat_model_refresh,_sat_model_info,_sat_rack_set_model,_sat_rack_take_model,_malloc,_free'
# Two files with the same functions:
#   sattari-fx.wasm          the rack. Effect 22 cannot be created; loading a model says so.
#   sattari-fx-models.wasm   the same with the amp-model code (vendor/nam), about 3.6 times the
#                            size, loaded only when a project has an amp model or one is added.
FLAGS=(-std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra -Wshadow -Isrc -Ivendor)
LINK=(--no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=67108864
  -sEXPORTED_FUNCTIONS="$EXPORTS")
em++ "${FLAGS[@]}" src/fx_rack.cpp "${LINK[@]}" -o build/fx/sattari-fx.wasm
# The amp-model code reports a bad file by throwing, so it is built apart with WebAssembly
# exceptions on and linked in; the rack itself stays without exceptions.
source test/amp_model_objects.sh
amp_model_objects build/fx/model-wasm em++ -O3 -msimd128 -fwasm-exceptions
em++ "${FLAGS[@]}" -DSAT_RACK_WITH_MODEL -c src/fx_rack.cpp -o build/fx/fx_rack.wasm.o
em++ -O3 -msimd128 -fwasm-exceptions build/fx/fx_rack.wasm.o "${AMP_MODEL_OBJECTS[@]}" "${LINK[@]}" \
  -o build/fx/sattari-fx-models.wasm
mkdir -p ../../src/studio-next/fx
for f in sattari-fx.wasm sattari-fx-models.wasm; do
  cp "build/fx/$f" "../../src/studio-next/fx/$f"
  shasum -a 256 "build/fx/$f"
  echo "$f: $(wc -c < "build/fx/$f") bytes, $(gzip -9 -c "build/fx/$f" | wc -c) gzipped"
done
