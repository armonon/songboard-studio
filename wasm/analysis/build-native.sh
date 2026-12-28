#!/bin/bash
# Native build of the analysis and its checks, with the system clang. No downloads.
#   wasm/analysis/build-native.sh                 build and run the checks
# With DESKTOP=<path to StemDeck-iPhone> the desktop's own TrackAnalysis.cpp is also built
# (read from there, nothing written there) as build/native/desktop_cli and desktop_check.
# -ffp-contract=off so that the native and WebAssembly builds can be compared.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/native
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -Isrc)
clang++ "${FLAGS[@]}" src/analysis.cpp test/analysis_check.cpp -o build/native/analysis_check
clang++ "${FLAGS[@]}" src/analysis.cpp test/cli.cpp -o build/native/analysis_cli
if [ -n "${DESKTOP:-}" ]; then
  OLD=(-std=c++17 -O2 -ffp-contract=off -Iinclude -Isrc -Itest/juce_shim
    -I"$DESKTOP/plugins/stemdeck/src" -I"$DESKTOP/core/include")
  SRC=("$DESKTOP/plugins/stemdeck/src/TrackAnalysis.cpp" test/desktop_run.cpp)
  clang++ "${OLD[@]}" "${SRC[@]}" test/analysis_check.cpp -o build/native/desktop_check
  clang++ "${OLD[@]}" "${SRC[@]}" test/cli.cpp -o build/native/desktop_cli
fi
./build/native/analysis_check
