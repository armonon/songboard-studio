# Sattari Songboard, web studio

The source of version abd49e0229. Licensed under the GNU Affero General Public License,
version 3 (LICENSE). Parts by others keep their own licences: src/studio-next/app/licence/NOTICE.md.
The Sattari name and marks are not licensed with the code.

    npm install
    npm run build      # writes .local-data/studio-beta
    npm run preview    # http://127.0.0.1:4300

The export for Ableton Live is not in this source, so the two tests that use it fail here.

The .wasm files are in the source. To build them again you need Emscripten:
wasm/engine/build-wasm.sh, wasm/dsp/build-wasm.sh and wasm/dsp/test/fx_build_wasm.sh.
