import { useSyncExternalStore } from 'react';

/**
 * Light, dark, or whatever the device says: the person's choice, kept on this device.
 *
 * The stylesheet draws its dark theme under `:root[data-theme='dark']`, never under a
 * `prefers-color-scheme` query, so that one attribute on `<html>` is the whole switch and
 * each theme is written once. The attribute always carries the theme in effect, never
 * "auto": with Auto chosen it is the device's answer, kept current here as the device
 * changes. Following the device stays the default, so a person who never opens Settings
 * gets what they had before this existed.
 *
 * The attribute is first written by the inline script in `index.html`, before the
 * stylesheet paints anything, because a module script runs after the first frame and a
 * dark-mode reader would get a white flash on every load. That script reads the same key
 * with the same rules as `readChoice` below; change one and change the other.
 *
 * Three answers rather than the two-state toggle a header switch should be. The
 * argument for two (a toggle that only offers the opposite of the device's theme) is
 * about a control that is always on screen, where a third state is noise between the
 * visitor and the page. This one lives on a settings page, read on purpose, and there
 * "back to following my device" has to be a thing you can choose: with two states, a
 * person who picked Dark on a dark device could never again tell the app to follow the
 * device into light.
 *
 * Per device, not per account: it is what the screen is like (a desk lamp, a phone at
 * night), and the device's own setting is per device too.
 *
 * A skin is a fourth kind of answer: a palette laid over one of the two themes, named
 * here in `SKINS` with the theme it sits on. Choosing one writes that theme to
 * `data-theme` as ever and the skin's name to `data-skin` beside it. The stylesheet has
 * the skin's tokens beside the themes' and its own rules, all under `[data-skin]`, at
 * the end (see "Skins" there). The theme stays a question with two answers
 * on purpose. Every `[data-theme='dark']` rule in the stylesheet, and every picture and
 * video picked by `useTheme`, was written against two; a skin that was a third value of
 * `data-theme` would have to be added to each of them, and again for the next skin. This
 * way a new skin is an entry here, an entry in `index.html`'s copy, and its own part of
 * the stylesheet. A skin does not follow the device: it is drawn for one ground, and a neon
 * palette on a light page is a different design, not this one inverted.
 */
export type Theme = 'light' | 'dark';

/** Each skin, the theme it is laid over, and its name on its tile in Settings. */
export const SKINS = {
  'cyberpunk-christmas': { base: 'dark', label: 'Neon Noel' },
} as const satisfies Record<string, { base: Theme; label: string }>;

export type Skin = keyof typeof SKINS;
export type ThemeChoice = 'auto' | 'light' | 'dark' | Skin;

/**
 * The colour of the installed app's title bar, and of a phone browser's own bar, which
 * both follow the page's `theme-color` as it changes. Light keeps the brand's green, which
 * is the icon's and the manifest's. Dark and the skins take their own ground (`--bg`), so
 * the bar reads as the top of the page: the green over them was the one strip of the
 * window that ignored the choice.
 *
 * Written out rather than read from `--bg`, because `index.html` needs them before the
 * stylesheet has loaded; `theme.test.ts` holds them to it. The manifest's `theme_color`
 * stays green: it is one file for everybody and cannot know a choice kept on a device, so
 * it shows only for the moment before the page is there to answer.
 */
export const BAR_COLORS: Record<Theme | Skin, string> = {
  light: '#2F6B4F',
  dark: '#16151a',
  'cyberpunk-christmas': '#070a1a',
};

function isSkin(value: string | null): value is Skin {
  return value !== null && Object.hasOwn(SKINS, value);
}

/**
 * The localStorage key, under `usePersistentState`'s prefix but a bare word rather than
 * JSON, so the inline script in `index.html` reads it without parsing anything.
 */
export const THEME_KEY = 'unbent.theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** The stored choice, or Auto for anything missing, unreadable or unknown. */
export function readChoice(): ThemeChoice {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw === 'light' || raw === 'dark' || isSkin(raw) ? raw : 'auto';
  } catch {
    // Storage can be disabled entirely; the device's own setting is the safe answer.
    return 'auto';
  }
}

function deviceTheme(): Theme {
  return typeof window !== 'undefined' && window.matchMedia?.(DARK_QUERY).matches ? 'dark' : 'light';
}

/** The theme a choice draws, on this device now: a skin's is the one it is laid over. */
export function resolveTheme(choice: ThemeChoice): Theme {
  if (choice === 'auto') return deviceTheme();
  return isSkin(choice) ? SKINS[choice].base : choice;
}

/** The skin a choice draws over its theme, if it is one. */
export function resolveSkin(choice: ThemeChoice): Skin | null {
  return isSkin(choice) ? choice : null;
}

const listeners = new Set<() => void>();

/** A choice storage refused to keep, held for this page so the control still answers. */
let fallback: ThemeChoice | null = null;

function apply(): void {
  const choice = currentChoice();
  const skin = resolveSkin(choice);
  document.documentElement.dataset.theme = resolveTheme(choice);
  if (skin) document.documentElement.dataset.skin = skin;
  else delete document.documentElement.dataset.skin;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', BAR_COLORS[skin ?? resolveTheme(choice)]);
  for (const listener of listeners) listener();
}

/**
 * Keeps `<html data-theme>` and `data-skin` true to the choice and the device from here on: the device
 * switching while Auto is chosen, and the choice changing in another tab of this app
 * (a `storage` event, which a tab never hears for its own writes). Called once, at start.
 */
export function installTheme(): void {
  apply();
  window.matchMedia?.(DARK_QUERY).addEventListener('change', apply);
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_KEY || event.key === null) apply();
  });
}

/** Stores a choice and draws it at once. Auto is stored as no key at all, the default. */
export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
    fallback = null;
  } catch {
    // Private browsing or a full quota: the choice still applies until the page goes.
    fallback = choice;
  }
  apply();
}

/**
 * Set while a page drawn inside a native screen is showing; see `followDeviceTheme`. True
 * from the start on a load of `/turnstile`, as the inline script in `index.html` has it,
 * so the frames before the route's `onEnter` are not drawn in the chosen theme either.
 */
let deviceOnly = typeof location !== 'undefined' && location.pathname === '/turnstile';

function currentChoice(): ThemeChoice {
  if (deviceOnly) return 'auto';
  return fallback ?? readChoice();
}

/** The theme in effect now, for script that draws once (a third-party widget). */
export function currentTheme(): Theme {
  return resolveTheme(currentChoice());
}

/**
 * Draws the page in the device's theme, whatever was chosen, until the returned function
 * is called. For a page the apps host inside a native screen (`/turnstile`): the native
 * screen around it follows the phone, and the web view shares the site's storage, so a
 * choice made in Settings would otherwise draw a dark box in the middle of a light screen.
 */
export function followDeviceTheme(): () => void {
  deviceOnly = true;
  apply();
  return () => {
    deviceOnly = false;
    apply();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The person's choice, for the control that sets it. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, currentChoice, () => 'auto');
}

/** The theme in effect, for what script has to pick by theme (a video's file, say). */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () => resolveTheme(currentChoice()), () => 'light');
}

/**
 * The `media` for a `<picture>`'s dark `<source>`, so a picture follows the choice and
 * not only the device. With Auto chosen it is the device's own query, which the browser
 * follows by itself; a chosen theme pins it on (`all`) or off (`not all`). A prerendered
 * page has no choice to read, so its copy says the device's query too.
 */
export function useDarkSourceMedia(): string {
  return useSyncExternalStore(
    subscribe,
    () => {
      const choice = currentChoice();
      if (choice === 'auto') return DARK_QUERY;
      return resolveTheme(choice) === 'dark' ? 'all' : 'not all';
    },
    () => DARK_QUERY,
  );
}

/** Calls `listener` whenever the theme in effect may have changed. For the app bridge. */
export function onThemeChange(listener: () => void): () => void {
  return subscribe(listener);
}
