// The online beta and the public source have no Ableton export: where its template came from is
// not known. The Finish page hides the switch; this stands in for src/utils/abletonExport/abletonPack.js.

/** A file name that works on macOS and Windows: the same rule as the main site's. */
export function safeName(value, fallback = 'Sattari export') {
  const cleaned = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

export function buildAbletonPack() {
  throw new Error('The beta has no Ableton export.');
}
