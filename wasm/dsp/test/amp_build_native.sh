#!/bin/bash
# Native build of the guitar amp and cabinet and their checks, with the system clang. No downloads.
#   wasm/dsp/test/amp_build_native.sh          build and run the checks
#   wasm/dsp/test/amp_build_native.sh build    build only
#   wasm/dsp/test/amp_build_native.sh cost     build and print only the block times
# Flags as for the effect rack (fx_build_native.sh): -ffp-contract=off so the result can match
# the WebAssembly build.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/amp
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Wshadow -Isrc -Itest)
clang++ "${FLAGS[@]}" -c src/amp_rack.cpp -o build/amp/amp_rack.o
clang++ "${FLAGS[@]}" build/amp/amp_rack.o test/amp_check.cpp -o build/amp/amp_check
if [ -f test/amp_render.cpp ]; then clang++ "${FLAGS[@]}" build/amp/amp_rack.o test/amp_render.cpp -o build/amp/amp_render; fi
case "${1:-check}" in
  build) ;;
  cost) uptime; ./build/amp/amp_check cost; uptime ;;
  *) uptime; ./build/amp/amp_check; uptime ;;
esac
