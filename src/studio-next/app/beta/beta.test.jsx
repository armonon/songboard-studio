// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import Gate from './Gate.jsx';
import { fit } from './fit.js';
import { REDIRECTS, STUDIO_ROUTES } from './routes.js';
import { safeName as siteName } from '../../../utils/abletonExport/abletonPack.js';
import { buildAbletonPack, safeName } from './noAbletonPack.js';

const browser = (over = {}) => ({
  WebAssembly: {},
  AudioWorkletNode: class {},
  indexedDB: {},
  innerWidth: 1440,
  navigator: {
    mediaDevices: { getUserMedia() {} },
    userAgentData: { brands: [{ brand: 'Chromium' }, { brand: 'Google Chrome' }] },
  },
  ...over,
});

describe('the online beta', () => {
  beforeEach(() => sessionStorage.clear());

  it('has the new studio and no other page', () => {
    expect(Object.keys(STUDIO_ROUTES)).toEqual(['/studio/next/*']);
    expect(REDIRECTS).toEqual({});
  });

  it('names files as the main site does, and has no Ableton export', () => {
    for (const name of ['Night Ferry', '  ..a/b:c?. ', '', null, 'x'.repeat(90), 'Søn\n1'])
      expect(safeName(name)).toBe(siteName(name));
    expect(() => buildAbletonPack()).toThrow();
  });

  it('knows Chrome on a computer, Safari, Edge and a narrow window', () => {
    expect(fit(browser())).toEqual({ missing: [], chrome: true, wide: true });
    const agent = (userAgent) => ({ mediaDevices: { getUserMedia() {} }, userAgent });
    const safari = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
    expect(fit(browser({ navigator: agent(safari) })).chrome).toBe(false);
    expect(fit(browser({ navigator: agent('Chrome/159.0 Safari/537.36 Edg/159.0') })).chrome).toBe(
      false
    );
    expect(fit(browser({ innerWidth: 390 })).wide).toBe(false);
    expect(fit(browser({ AudioWorkletNode: undefined })).missing).toEqual(['AudioWorklet']);
  });

  it('opens at once where it was tried, asks first elsewhere, and remembers the answer', () => {
    const tried = render(<Gate found={{ missing: [], chrome: true, wide: true }}>studio</Gate>);
    expect(tried.container.textContent).toBe('studio');
    tried.unmount();
    const other = { missing: [], chrome: false, wide: true };
    const first = render(<Gate found={other}>studio</Gate>);
    expect(first.container.textContent).toContain('only been tried in Chrome');
    fireEvent.click(screen.getByRole('button', { name: 'Open it anyway' }));
    expect(first.container.textContent).toBe('studio');
    first.unmount();
    expect(render(<Gate found={other}>studio</Gate>).container.textContent).toBe('studio');
  });

  it('offers no way in where the studio cannot run', () => {
    render(<Gate found={{ missing: ['AudioWorklet'], chrome: true, wide: true }}>studio</Gate>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'About and source code' })).toBeTruthy();
  });
});
