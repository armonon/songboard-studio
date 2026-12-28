#!/bin/bash
# The amp and the cabinet as effects 20 and 21 of the rack: checks that through sat_rack_* they
# give the same samples as the two modules alone (sat_amp_*), report the same latency, and are
# in the rack's catalogue. The rack's own checks (fx_build_native.sh) run over them as well.
#   wasm/dsp/test/amp_hook_check.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/amp
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -w -Isrc -Ivendor -Itest)
clang++ "${FLAGS[@]}" -c src/fx_rack.cpp -o build/amp/fx_rack.o
clang++ "${FLAGS[@]}" -c src/amp_rack.cpp -o build/amp/amp_rack.o
clang++ "${FLAGS[@]}" build/amp/fx_rack.o build/amp/amp_rack.o test/amp_hook_check.cpp -o build/amp/amp_hook_check
./build/amp/amp_hook_check
