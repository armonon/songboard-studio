# lamejs (vendored)

The MP3 encoder used by Export. **Do not edit these files.**

- Package: `@breezystack/lamejs` 1.2.7, a JavaScript port of LAME 3.98
- Source: <https://github.com/shijinyu/lamejs> (fork of <https://github.com/zhuker/lamejs>); LAME is at <https://lame.sourceforge.io>
- Licence: LGPL-3.0. `LICENSE` is the package's own note; `COPYING.LESSER` and `COPYING` are the
  LGPL-3.0 and GPL-3.0 texts (copied from this Mac's Homebrew `gmp` 6.3.0 and `ffmpeg` 8.0.1, not from the package)
- Taken from: `lamejs-1.2.7.tgz`, downloaded by the coordinator, cleared by the owner
- `lamejs-1.2.7.tgz` sha512 (npm integrity): `sha512-6wc7ck65ctA75Hq7FYHTtTvGnYs6msgdxiSUICQ+A01nVOWg6rqouZB8IdyteRlfpYYiFovkf67dIeOgWIUzTA==`
- `lamejs.js` (the package's `dist/lamejs.js`, unmodified) sha256: `1c5f944911ccf2f6e29ab36c2e568363210ab16f50c0d76077060f40ecf91d28`
- `LICENSE` sha256: `cd144ca132e3842b01f5ed2d6f3a32141e24a1cc15e115aa5f19a2294ce0a379`

It is loaded only when someone exports MP3 (its own chunk in the build). The build minifies it;
the readable file here is the one to change if someone wants to replace the library.
