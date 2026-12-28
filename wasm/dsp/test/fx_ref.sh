#!/bin/sh
# The effect rack against the plug-in suite's own modules (built with real JUCE) and the desktop
# app's limiter and loudness meter, on the same generated signals. Needs both other repositories
# on this machine; both are only read. Builds about 80 MB in a temporary folder and removes it.
set -e
root=$(cd "$(dirname "$0")/../../.." && pwd)
suite=${SUITE_REPO:-$HOME/Projects/sattari-plugins-main}
commit=${SUITE_COMMIT:-be9116a3853a8c1587e56489b4ecbc9732a0ba29}
desktop=${DESKTOP_REPO:-$HOME/Projects/StemDeck-iPhone}
work=$(mktemp -d "${TMPDIR:-/tmp}/fxref.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/suite"
git -C "$suite" archive "$commit" core/include | tar -x -C "$work/suite"
cmake -S "$root/wasm/dsp/test/fx_ref" -B "$work/build" -DCMAKE_BUILD_TYPE=Release \
  -DSUITE="$work/suite" -DJUCE_DIR="$desktop/third_party/JUCE" \
  -DDESKTOP="$desktop/plugins/stemdeck/src" -DFX="$root" > "$work/configure.log" || { cat "$work/configure.log"; exit 1; }
cmake --build "$work/build" -j 4 > "$work/build.log" 2>&1 || { tail -40 "$work/build.log"; exit 1; }
"$work/build/fxref_artefacts/Release/fxref"
