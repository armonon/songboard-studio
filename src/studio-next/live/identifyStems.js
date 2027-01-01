const aliases = {
  vocals: /^(vocals?|vox|voice|acapella|acappella)$/,
  drums: /^(drums?|percussion|perc|drumkit|beats?)$/,
  bass: /^(bass|bassline)$/,
  other: /^(other|others|music|instruments|rest|accompaniment)$/,
};
const roles = Object.keys(aliases);
const tokens = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
const matches = (words) => roles.filter((role) => words.some((word) => aliases[role].test(word)));

export function identifyStems(names) {
  const slots = Object.fromEntries(roles.map((role) => [role, null]));
  const ambiguous = [],
    ignored = [],
    files = [];
  names.forEach((name, i) => {
    const parts = name.split(/[/\\]/);
    if (
      parts.some((p) => p.startsWith('.') || p === '__MACOSX') ||
      !/\.(wav|mp3|m4a|flac|ogg|opus|aac|aiff?|webm)$/i.test(name)
    ) {
      ignored.push(i);
    } else files.push([i, parts]);
  });
  if (files.length === 1) return { slots, ambiguous, ignored, single: files[0][0] };

  const candidates = new Map(roles.map((role) => [role, []]));
  for (const [i, parts] of files) {
    const words = tokens(parts.pop().replace(/\.[^.]+$/, ''));
    let labels = matches(words);
    if (!labels.length && /^(mix|mixture|master|fullmix)$/.test(words.at(-1))) {
      ignored.push(i);
      continue;
    }
    if (!labels.length && parts.length) labels = matches(tokens(parts.at(-1)));
    if (labels.length === 1) candidates.get(labels[0]).push(i);
    else ambiguous.push(i);
  }
  for (const [role, indices] of candidates) {
    if (indices.length === 1) slots[role] = indices[0];
    else ambiguous.push(...indices);
  }
  const order = (a, b) => a - b;
  return { slots, ambiguous: ambiguous.sort(order), ignored: ignored.sort(order), single: null };
}
