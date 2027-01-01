import { beforeEach, expect, it, vi } from 'vitest';

let askToKeep;
beforeEach(async () => {
  vi.resetModules();
  ({ askToKeep } = await import('./keepStorage.js'));
});
it('asks once, and not when it is already protected', async () => {
  const storage = { persisted: vi.fn(async () => false), persist: vi.fn(async () => true) };
  expect(await askToKeep(storage)).toBe(true);
  await askToKeep(storage);
  expect(storage.persist).toHaveBeenCalledTimes(1);
});
it('leaves protected storage alone', async () => {
  const storage = { persisted: async () => true, persist: vi.fn() };
  expect(await askToKeep(storage)).toBe(true);
  expect(storage.persist).not.toHaveBeenCalled();
});
it('is a plain no where the browser has none of it or refuses', async () => {
  expect(await askToKeep(undefined)).toBe(false);
});
