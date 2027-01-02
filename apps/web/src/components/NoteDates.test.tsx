import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NoteDates } from './NoteDates.js';

const DAY = 86_400_000;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NoteDates', () => {
  it('opens History from the updated date', () => {
    const open = vi.fn();
    render(<NoteDates createdAt={0} updatedAt={Date.now() - 3 * DAY} onOpenHistory={open} />);
    fireEvent.click(screen.getByRole('button', { name: 'Updated 3 days ago' }));
    expect(open).toHaveBeenCalledOnce();
  });

  it('keeps the date as text where History cannot be opened', () => {
    render(<NoteDates createdAt={0} updatedAt={Date.now() - 3 * DAY} />);
    expect(screen.getByText('Updated 3 days ago')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  // Creating a note and saving its first words are two writes a moment apart.
  it('says only when a note was created until it has been updated since', () => {
    const at = Date.now() - 3 * DAY;
    render(<NoteDates createdAt={at} updatedAt={at + 5_000} onOpenHistory={() => {}} />);
    expect(screen.getByText('Created 3 days ago')).toBeTruthy();
    expect(screen.queryByText(/Updated/)).toBeNull();
  });

  // The server's date would be the one before the typing on screen, or none at all.
  it('says a note was updated offline rather than when the server last heard of it', () => {
    const at = Date.now() - 30 * DAY;
    render(<NoteDates createdAt={at} updatedAt={at} updatedOffline />);
    expect(screen.getByText('Updated offline')).toBeTruthy();
  });

  it('moves on while the note stays open', () => {
    vi.useFakeTimers();
    render(<NoteDates createdAt={0} updatedAt={Date.now()} />);
    expect(screen.getByText('Updated just now')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    expect(screen.getByText('Updated 5 minutes ago')).toBeTruthy();
  });
});
