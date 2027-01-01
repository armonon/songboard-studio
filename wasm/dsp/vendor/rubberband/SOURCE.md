# Rubber Band Library 3.3.0, as copied here

- From: `third_party/rubberband` in the StemDeck iPhone project (the desktop
  product's own copy; that folder is not a git repository of its own). The repository around it
  was at `76ac41be6918cf0ec43c9a96456d8ba507f8658a` on 2026-12-26.
- Upstream: Rubber Band Library by Particular Programs Ltd, version 3.3.0.
- Licence: GNU General Public License, version 2 or (at your option) any later version; a
  commercial licence is sold separately by the authors. The licence text is `COPYING` here.
  Whatever is shipped with this code inside it must be offered under a GPL-compatible licence.
- Copied: `COPYING`, `rubberband/` (the public headers), `src/` (the library).
- Left out: `src/jni/` (Java), `src/test/` (its own tests), `src/rubberband-c.cpp` (its C
  interface), `single/` (its one-file build, which pulls those in), and everything outside
  those folders (build files, command-line tool, plugins, documentation).
- Edited: nothing. 75 files; four spot-checked byte for byte against the source on 2026-12-26
  (`COPYING`, `src/RubberBandStretcher.cpp`, `src/finer/R3Stretcher.cpp`,
  `rubberband/RubberBandStretcher.h`). sha256 of the sorted list of every file's sha256:
  `0392eb82574874c610795a7b421bb8606d2ce7e9cb7c8622b80c13176cd1c4e4`
  (`find . -type f | sort | xargs shasum -a 256 | shasum -a 256`, run in this folder before
  this file was added).
- What is done differently, in the wrapper `wasm/dsp/src/deck_rubberband.cpp` and not here:
  the built-in FFT and plain sine and cosine on every platform, so that the native build and
  the WebAssembly build run the same code; and every `malloc` and `free` of the library goes to
  a pool that keeps freed blocks, because the library frees and takes memory again when it is
  reset and when the pitch ratio changes.
