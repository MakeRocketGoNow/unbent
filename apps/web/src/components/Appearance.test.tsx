import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { THEME_KEY } from '../theme.js';
import { Appearance } from './Appearance.js';

vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));

describe('Appearance', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('offers the themes and then the skins by name, with Auto chosen until something else is', () => {
    render(<Appearance />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual(['Auto', 'Light', 'Dark', 'Neon Noel']);
    expect(screen.getByRole('radio', { name: 'Auto' })).toHaveProperty('checked', true);
    expect(screen.getByText(/Follows this device, which is light now/)).toBeTruthy();
  });

  it('draws and keeps a choice at once', () => {
    render(<Appearance />);
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveProperty('checked', true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(screen.getByText(/Kept on this device only/)).toBeTruthy();
  });

  /** The tile is drawn from the skin's own tokens, so it has to carry the skin's name. */
  it('draws a skin over its theme, on the page and on its tile', () => {
    render(<Appearance />);
    const radio = screen.getByRole('radio', { name: 'Neon Noel' });
    expect(radio.closest('label')?.querySelector('.theme-mini')?.getAttribute('data-skin')).toBe('cyberpunk-christmas');
    fireEvent.click(radio);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.skin).toBe('cyberpunk-christmas');
  });
});
