// Content names. The text of a document is the same for the same document: keys in order.
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export const sha256 = async (bytes) =>
  hex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)));

export function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
    .join(',')}}`;
}

export const textBytes = (value) => new TextEncoder().encode(stableJson(value));
export const bytesText = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
