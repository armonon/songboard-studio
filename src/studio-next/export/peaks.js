// An MP3 can read over full scale once decoded, even from a song limited to -1 dB. Such a file
// is encoded again, turned down by just enough.

const MARGIN_DB = 0.05;
const PASSES = 6;

/**
 * `make(gainDb)` gives the file's bytes, `meter(bytes)` reads them ({ truePeakDb }). Returns
 * { bytes, read, turnedDownDb }: the chosen loudness is kept (turnedDownDb 0) unless the file
 * reads over 0 dBTP.
 */
export async function keepUnderZero(make, meter) {
  let tenths = 0; // how far it is turned down, in tenths of a dB
  for (let pass = 0; pass < PASSES; pass += 1) {
    const bytes = await make((0 - tenths) / 10);
    const read = await meter(bytes);
    if (read.truePeakDb <= 0) return { bytes, read, turnedDownDb: tenths / 10 };
    // Encoding again does not move the peak by exactly the gain, so it is read again.
    tenths += Math.ceil((read.truePeakDb + MARGIN_DB) * 10);
  }
  throw new Error('The MP3 could not be kept under 0 dB.');
}
