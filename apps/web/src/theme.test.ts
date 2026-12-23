import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, renderHook } from '@testing-library/react';
import {
  BAR_COLORS,
  SKINS,
  THEME_KEY,
  installTheme,
  readChoice,
  resolveSkin,
  resolveTheme,
  setThemeChoice,
  useDarkSourceMedia,
  useThemeChoice,
} from './theme.js';

/** jsdom has no `matchMedia`; this one answers the dark query as the test says. */
let deviceDark = false;
let onDeviceChange: (() => void) | null = null;
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query === '(prefers-color-scheme: dark)' && deviceDark,
  addEventListener: (_: string, listener: () => void) => {
    onDeviceChange = listener;
  },
  removeEventListener: () => {},
}));

function addBar(): HTMLMetaElement {
  const bar = document.createElement('meta');
  bar.name = 'theme-color';
  document.head.appendChild(bar);
  return bar;
}

describe('theme', () => {
  beforeEach(() => {
    localStorage.clear();
    deviceDark = false;
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.skin;
  });
  afterEach(() => {
    localStorage.clear();
    document.querySelector('meta[name="theme-color"]')?.remove();
  });

  it('follows the device until something is chosen', () => {
    expect(readChoice()).toBe('auto');
    expect(resolveTheme('auto')).toBe('light');
    deviceDark = true;
    expect(resolveTheme('auto')).toBe('dark');
  });

  it('holds a chosen theme against the device', () => {
    deviceDark = true;
    setThemeChoice('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  /** Auto is the absence of a choice, so going back to it leaves nothing behind. */
  it('stores Auto as no key at all', () => {
    setThemeChoice('dark');
    setThemeChoice('auto');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('reads anything it does not know as Auto', () => {
    localStorage.setItem(THEME_KEY, '"dark"');
    expect(readChoice()).toBe('auto');
  });

  it('follows the device as it changes while Auto is chosen', () => {
    installTheme();
    expect(document.documentElement.dataset.theme).toBe('light');
    deviceDark = true;
    onDeviceChange?.();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  /**
   * `index.html` draws the first frame before any module runs, so it has its own copy of
   * the rule. This runs that copy against the same cases, so the two cannot drift.
   */
  it('agrees with the inline script in index.html', () => {
    const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../index.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    // The script can only set a tag the parser has already reached.
    expect(html.indexOf('<meta name="theme-color"')).toBeGreaterThan(-1);
    expect(html.indexOf('<meta name="theme-color"')).toBeLessThan(html.indexOf('<script>'));
    const bar = addBar();
    expect(script).toContain(`'${THEME_KEY}'`);
    for (const stored of [null, 'light', 'dark', 'nonsense', 'toString', ...Object.keys(SKINS)]) {
      for (const dark of [false, true]) {
        deviceDark = dark;
        if (stored === null) localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, stored);
        delete document.documentElement.dataset.theme;
        delete document.documentElement.dataset.skin;
        bar.content = '';
        new Function(script!)();
        const where = `${stored} on a ${dark ? 'dark' : 'light'} device`;
        expect(document.documentElement.dataset.theme, where).toBe(resolveTheme(readChoice()));
        expect(document.documentElement.dataset.skin ?? null, where).toBe(resolveSkin(readChoice()));
        expect(bar.content, where).toBe(BAR_COLORS[resolveSkin(readChoice()) ?? resolveTheme(readChoice())]);
      }
    }
  });

  /**
   * Every dark rule keys off `[data-theme='dark']`. One written the old way, under the
   * media query, would follow the device past the person's choice and fail nowhere else.
   */
  it('keeps the stylesheet free of colour-scheme media queries', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
    expect(css).not.toMatch(/@media[^{]*prefers-color-scheme/);
  });

  /**
   * A skin is tokens over a theme, never a third theme: the theme's attribute still says
   * light or dark, which is what every dark rule and every themed picture reads.
   */
  it('draws a skin over its theme, and takes it off again', () => {
    deviceDark = false;
    for (const [skin, { base }] of Object.entries(SKINS)) {
      setThemeChoice(skin as keyof typeof SKINS);
      expect(localStorage.getItem(THEME_KEY)).toBe(skin);
      expect(document.documentElement.dataset.theme).toBe(base);
      expect(document.documentElement.dataset.skin).toBe(skin);
    }
    setThemeChoice('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.skin).toBeUndefined();
  });

  /** A block of tokens nothing selects, or a skin with none, is a tile that draws Dark. */
  it('has a block of tokens in the stylesheet for every skin, on the page and on its tile', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
    for (const skin of Object.keys(SKINS)) {
      expect(css).toContain(`:root[data-skin='${skin}'],\n.theme-mini[data-skin='${skin}'] {`);
    }
  });

  it('colours the title bar with the choice', () => {
    const bar = addBar();
    for (const choice of ['dark', 'cyberpunk-christmas', 'light'] as const) {
      setThemeChoice(choice);
      expect(bar.content).toBe(BAR_COLORS[choice]);
    }
    deviceDark = true;
    setThemeChoice('auto');
    expect(bar.content).toBe(BAR_COLORS.dark);
  });

  /** Copies of `--bg`, so a ground that changes has to bring its title bar with it. */
  it('keeps each dark title bar the colour of its page', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8');
    const ground = (selector: string) => css.split(`:root[${selector}],`)[1]?.match(/--bg: (#[0-9a-f]+);/)?.[1];
    expect(BAR_COLORS.dark).toBe(ground("data-theme='dark'"));
    for (const skin of Object.keys(SKINS) as (keyof typeof SKINS)[]) {
      expect(BAR_COLORS[skin], skin).toBe(ground(`data-skin='${skin}'`));
    }
  });

  /** A choice made in another tab reaches this one through the `storage` event alone. */
  it('takes up a choice made in another tab', () => {
    installTheme();
    expect(document.documentElement.dataset.theme).toBe('light');
    localStorage.setItem(THEME_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  /** The dark `<source>` of every front and features picture follows these three answers. */
  it('points a picture at the device, or pins it to the chosen theme', () => {
    const { result } = renderHook(() => useDarkSourceMedia());
    expect(result.current).toBe('(prefers-color-scheme: dark)');
    act(() => setThemeChoice('dark'));
    expect(result.current).toBe('all');
    act(() => setThemeChoice('light'));
    expect(result.current).toBe('not all');
    act(() => setThemeChoice('auto'));
    expect(result.current).toBe('(prefers-color-scheme: dark)');
  });

  /** Private browsing refuses the write; the choice still holds for the page. */
  it('holds a choice storage refused for as long as the page is open', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const { result } = renderHook(() => useThemeChoice());
    act(() => setThemeChoice('dark'));
    expect(result.current).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    setItem.mockRestore();
    act(() => setThemeChoice('auto'));
    expect(result.current).toBe('auto');
  });
});
