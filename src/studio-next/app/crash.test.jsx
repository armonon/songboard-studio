// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import Crash from './Crash.jsx';

const show = (message) => {
  const Broken = () => {
    throw Error(message);
  };
  const routes = [{ path: '/', element: <Broken />, errorElement: <Crash /> }];
  render(<RouterProvider router={createMemoryRouter(routes)} />);
};
describe('the crash screen', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('says what happened in plain words, with a way on and the details', () => {
    show('x is not a function');
    expect(screen.getByRole('heading').textContent).toBe('Something went wrong');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toMatch(/^\/studio/);
    expect(screen.getByText(/x is not a function/)).toBeTruthy();
  });

  it('asks for a reload when the page was updated underneath it', () => {
    show('Failed to fetch dynamically imported module: /a.js');
    expect(screen.getByRole('heading').textContent).toBe('This page needs a reload');
  });
});
