// The response headers of the studio's own origin. The preview server sends these, the build
// writes them to `_headers`, and deploy/netlify.toml repeats them (headers.test.js checks).
const CSP = [
  "default-src 'self'",
  // 'wasm-unsafe-eval' compiles WebAssembly; it does not allow eval of JavaScript.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self'",
  // The stem separation and lyric models are downloaded from Hugging Face on request.
  "connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

export const HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': CSP,
  'Permissions-Policy':
    'microphone=(self), midi=(self), cross-origin-isolated=(self), camera=(), geolocation=(), payment=(), usb=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

// The online beta: search engines stay out, and it talks to no other server at all.
export const BETA_HEADERS = {
  ...HEADERS,
  'Content-Security-Policy': CSP.replace(/connect-src [^;]+/, "connect-src 'self' blob: data:"),
  'X-Robots-Tag': 'noindex, nofollow',
};

export const NO_CACHE = ['/sw.js', '/index.html'];

export function headersFile(headers = HEADERS) {
  const all = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
  const fresh = NO_CACHE.map((path) => `${path}\n  Cache-Control: no-cache`);
  // The names of these files change with their contents, so a browser may keep them.
  const kept = '/assets/*\n  Cache-Control: public, max-age=31536000, immutable';
  return `/*\n${all.join('\n')}\n${fresh.join('\n')}\n${kept}\n`;
}
