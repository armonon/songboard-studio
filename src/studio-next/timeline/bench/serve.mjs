/* global process -- a command-line tool */
// Serves a built bench and opens Chrome, for the scripts beside this one.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { chromium } from 'playwright';

const configFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vite.config.js');

export const start = async () => {
  await build({ configFile, logLevel: 'error' });
  const server = await preview({ configFile, logLevel: 'error' });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-precise-memory-info'],
  });
  return {
    browser,
    url: 'http://127.0.0.1:4411/',
    close: async () => {
      await browser.close();
      await new Promise((done) => server.httpServer.close(done));
    },
  };
};
