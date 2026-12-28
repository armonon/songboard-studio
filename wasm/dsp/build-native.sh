#!/bin/bash
# Native build of the C interface and its checks, with the system clang. No downloads.
#   wasm/dsp/build-native.sh          build and run the self-checks
#   wasm/dsp/build-native.sh build    build only
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/native
FLAGS=(-std=c++17 -O2 -ffp-contract=off -fno-exceptions -fno-rtti -Wall -Wextra -Iinclude -Ivendor)
SOURCES=(src/sat_tuner.cpp src/sat_drums.cpp)
clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/native_check.cpp -o build/native/native_check
clang++ "${FLAGS[@]}" "${SOURCES[@]}" test/sat_render.cpp -o build/native/sat_render
if [ "${1:-check}" != "build" ]; then ./build/native/native_check; fi
