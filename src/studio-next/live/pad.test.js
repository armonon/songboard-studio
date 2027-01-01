import { test, expect, vi } from 'vitest';
import { padPress } from './pad.js';
test('one action on contact, none on release or secondary click', () => {
  const action = vi.fn();
  padPress({ type: 'pointerdown', button: 0 }, action);
  expect(action).toHaveBeenCalledTimes(1);
  padPress({ type: 'click', detail: 1 }, action);
  padPress({ type: 'pointerdown', button: 2 }, action);
  expect(action).toHaveBeenCalledTimes(1);
  padPress({ type: 'click', detail: 0 }, action);
  expect(action).toHaveBeenCalledTimes(2);
});
