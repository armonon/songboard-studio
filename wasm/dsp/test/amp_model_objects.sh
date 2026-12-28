#!/bin/bash
# Compiles the amp-model code (vendor/nam and src/amp_model.cpp) into objects, for any build
# that defines SAT_RACK_WITH_MODEL. Meant to be sourced, from wasm/dsp:
#
#   source test/amp_model_objects.sh
#   amp_model_objects build/fx/model clang++ -O2 -ffp-contract=off        # native
#   amp_model_objects build/fx/model-wasm em++ -O3 -msimd128 -fwasm-exceptions
#   ... link "${AMP_MODEL_OBJECTS[@]}"
#
# This code throws to report a bad file, so it is built with exceptions on (and C++20, as its
# own build asks), unlike the rest of the rack. EIGEN_MPL2_ONLY keeps Eigen to its MPL2 parts.
# NDEBUG as in the code's own release build; src/amp_model_json.h goes in front of every file,
# so a key missing from a description is a refusal and not a read from nowhere. An object newer than its source is kept.
amp_model_objects() {
  local out="$1" compiler="$2"
  shift 2
  local flags=(-std=c++20 -w -DNDEBUG -DEIGEN_MPL2_ONLY -DNAM_SAMPLE_FLOAT -DNAM_ENABLE_A2_FAST
    -include src/amp_model_json.h -Isrc -Ivendor/nam -Ivendor/nam/NAM -Ivendor/nam/eigen -Ivendor/nam/nlohmann "$@")
  mkdir -p "$out"
  AMP_MODEL_OBJECTS=()
  local source object
  for source in src/amp_model.cpp vendor/nam/NAM/*.cpp vendor/nam/NAM/wavenet/*.cpp; do
    object="$out/$(echo "${source#vendor/nam/NAM/}" | tr '/' '_' | sed 's/\.cpp$/.o/')"
    if [ ! -f "$object" ] || [ "$source" -nt "$object" ] || [ src/amp_model_core.h -nt "$object" ] ||
      [ src/amp_model_json.h -nt "$object" ]; then
      "$compiler" "${flags[@]}" -c "$source" -o "$object"
    fi
    AMP_MODEL_OBJECTS+=("$object")
  done
}
