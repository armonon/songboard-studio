#!/bin/bash
# Native build and checks of the amp-model effect (rack effect 22). No downloads.
#   wasm/dsp/test/amp_model_build_native.sh [cost|strangers|asan] file.nam [file.nam ...]
# Model files are test input by path; none is in the repository.
#   cost      block times only (run on a quiet machine)
#   strangers only the bad files: weight lists too short, too long and empty, descriptions
#             changed, garbled and cut short, and kinds and sizes no real model has
#   asan      `strangers` in a build with the address and undefined-behaviour sanitizers,
#             which stops at the first read or write out of bounds
set -euo pipefail
cd "$(dirname "$0")/.."
MODE=""
case "${1:-}" in cost|strangers|asan) MODE="$1"; shift ;; esac
FILES=()
for f in ${@+"$@"}; do FILES+=("$(cd "$(dirname "$f")" && pwd)/$(basename "$f")"); done
EXTRA=()
OUT=build/fx/model
if [ "$MODE" = asan ]; then EXTRA=(-fsanitize=address,undefined -fno-sanitize-recover=undefined -g); OUT=build/fx/model-asan; fi
source test/amp_model_objects.sh
amp_model_objects "$OUT" clang++ -O2 -ffp-contract=off ${EXTRA[@]+"${EXTRA[@]}"}
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Wshadow -Isrc -Ivendor -Itest -DSAT_RACK_WITH_MODEL ${EXTRA[@]+"${EXTRA[@]}"})
clang++ "${FLAGS[@]}" -c src/fx_rack.cpp -o "$OUT/fx_rack.o"
clang++ "${FLAGS[@]}" "$OUT/fx_rack.o" "${AMP_MODEL_OBJECTS[@]}" test/amp_model_check.cpp -o "$OUT/amp_model_check"
uptime
case "$MODE" in
  cost) "$OUT/amp_model_check" cost ${FILES[@]+"${FILES[@]}"} ;;
  strangers | asan) "$OUT/amp_model_check" strangers ${FILES[@]+"${FILES[@]}"} ;;
  *) "$OUT/amp_model_check" ${FILES[@]+"${FILES[@]}"} ;;
esac
uptime
