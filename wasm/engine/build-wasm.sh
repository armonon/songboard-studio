#!/bin/bash
# WebAssembly build of the engine (mixer, tuner, drum kit) with Emscripten.
# The result is copied to src/studio-next/engine/sattari-engine.wasm, which is committed so the
# bench page works without a compiler. Rebuild and commit it whenever wasm/engine or wasm/dsp
# changes.
#
# Flags as in wasm/dsp/build-wasm.sh (single thread, SIMD, no exceptions, no file system, a
# plain .wasm with no JavaScript glue), except the memory:
#   -sINITIAL_MEMORY  256 MB, fixed (no growth, so the audio thread never sees memory move).
#                     The largest engine (32 tracks, 8 tuners, 128 echoes) takes 52 MB; the
#                     rest is for clip audio: about 190 MB, 16 minutes of stereo at 48 kHz.
#                     The browser only commits the pages that are touched.
#   -sABORTING_MALLOC=0  what does not fit is refused (NULL), and the engine plays on.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v em++ >/dev/null 2>&1; then
  echo "em++ (Emscripten) is not on the PATH. Run: source ~/emsdk/emsdk_env.sh" >&2
  echo "Nothing was downloaded and nothing was built." >&2
  exit 3
fi
mkdir -p build/wasm
SOURCES='src/sat_engine.cpp ../dsp/src/sat_tuner.cpp ../dsp/src/sat_drums.cpp ../dsp/src/inst_rack.cpp ../dsp/src/inst_slices.cpp ../dsp/src/fx_rack.cpp'
EXPORTS='_sat_engine_abi_version,_sat_engine_create,_sat_engine_destroy,_sat_engine_push,_sat_engine_process,_sat_engine_mirror,_sat_engine_mirror_size,_sat_engine_latency,_sat_engine_memory_bytes,_sat_engine_source_alloc,_sat_engine_source_data,_sat_engine_source_free,_sat_engine_source_open,_sat_engine_audio_budget,_sat_engine_source_chunk,_sat_engine_source_chunk_ready,_sat_engine_source_chunk_drop,_sat_engine_audio_bytes,_sat_engine_env_alloc,_sat_engine_env_free,_sat_buffer_create,_sat_buffer_destroy,_sat_engine_inst_source_alloc,_sat_engine_inst_source_free,_sat_engine_rack_create,_sat_engine_rack_param,_sat_engine_rack_prepare,_sat_engine_rack_free,_sat_engine_rack_get,_sat_engine_process_in,_sat_engine_record_prepare,_sat_engine_record_read,_sat_engine_record_marks'
em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra \
  -Iinclude -I../dsp/include -I../dsp/vendor -I../dsp/src \
  $SOURCES \
  --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=268435456 -sABORTING_MALLOC=0 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -o build/wasm/sattari-engine.wasm
em++ --version | head -1 > build/wasm/toolchain.txt
shasum -a 256 build/wasm/sattari-engine.wasm | tee -a build/wasm/toolchain.txt
cp build/wasm/sattari-engine.wasm ../../src/studio-next/engine/sattari-engine.wasm
ls -l ../../src/studio-next/engine/sattari-engine.wasm

# The same engine with the amp-model code (effect 22), fetched only by a project that holds a
# model. That code reports a bad file by throwing, so this one has WebAssembly exceptions.
rm -rf build/wasm/models && mkdir -p build/wasm/models
(cd ../dsp && source test/amp_model_objects.sh &&
  amp_model_objects ../engine/build/wasm/models/nam em++ -O3 -msimd128 -fwasm-exceptions &&
  printf '../dsp/%s\n' "${AMP_MODEL_OBJECTS[@]}" >../engine/build/wasm/models/objects.txt)
OBJECTS=()
while IFS= read -r object; do OBJECTS+=("${object/#..\/dsp\/..\/engine\//}"); done <build/wasm/models/objects.txt
for source in $SOURCES; do
  object="build/wasm/models/$(basename "${source%.cpp}").o"
  em++ -std=c++17 -O3 -msimd128 -fno-exceptions -fno-rtti -Wall -Wextra -DSAT_RACK_WITH_MODEL \
    -Iinclude -I../dsp/include -I../dsp/vendor -I../dsp/src -c "$source" -o "$object"
  OBJECTS+=("$object")
done
em++ -O3 -msimd128 -fwasm-exceptions "${OBJECTS[@]}" \
  --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=268435456 -sABORTING_MALLOC=0 \
  -sEXPORTED_FUNCTIONS="$EXPORTS,_sat_engine_rack_model,_sat_engine_rack_model_spare" \
  -o build/wasm/sattari-engine-models.wasm
shasum -a 256 build/wasm/sattari-engine-models.wasm | tee -a build/wasm/toolchain.txt
cp build/wasm/sattari-engine-models.wasm ../../src/studio-next/engine/sattari-engine-models.wasm
ls -l ../../src/studio-next/engine/sattari-engine-models.wasm
