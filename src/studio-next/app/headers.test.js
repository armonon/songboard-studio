import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { BETA_HEADERS, HEADERS, headersFile } from './headers.js';

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('studio origin headers', () => {
  it('are repeated exactly in the second site config', () => {
    const toml = read('src/studio-next/app/deploy/netlify.toml');
    for (const [name, value] of Object.entries(HEADERS))
      expect(toml).toContain(`${name} = ${JSON.stringify(value)}`);
  });

  it('isolate the page, allow WebAssembly and the microphone, and no inline or eval script', () => {
    expect(HEADERS['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(HEADERS['Cross-Origin-Embedder-Policy']).toBe('require-corp');
    const script = HEADERS['Content-Security-Policy'].match(/script-src ([^;]+)/)[1];
    expect(script).toBe("'self' 'wasm-unsafe-eval'");
    expect(HEADERS['Permissions-Policy']).toContain('microphone=(self)');
    expect(HEADERS['Permissions-Policy']).toContain('midi=(self)');
    expect(headersFile()).toContain('Cross-Origin-Embedder-Policy: require-corp');
  });

  it('of the online beta keep search engines out and reach no other server', () => {
    const file = headersFile(BETA_HEADERS);
    expect(file).toContain('X-Robots-Tag: noindex');
    expect(file).not.toMatch(/https?:/);
    for (const name of Object.keys(HEADERS)) expect(BETA_HEADERS[name]).toBeTruthy();
  });

  it('leave the live site config without require-corp', () => {
    expect(read('netlify.toml')).not.toContain('require-corp');
  });
});
