import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAutosave } from './useAutosave.js';

/**
 * Autosave must not fire for a value it was merely handed.
 *
 * Workspace stays mounted when the route param changes (it is the same instance with a
 * new note id) and seeds its draft from the loaded note one render after that. A "skip
 * the first render" guard is spent on the empty initial draft, so the seeded value looks
 * like an edit and every note is written just by being opened, which silently rewrites
 * `updated_at` and destroys the real modification dates carried over from Evernote.
 * `resetKey` is what makes the guard per-note instead of per-mount.
 */
describe('useAutosave priming', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not save the value it is seeded with', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    // Mirrors the workspace: autosave stays off until the note has loaded, so the seeded
    // draft (not the empty placeholder) is the first value autosave ever sees.
    const { rerender } = renderHook(
      ({ value, enabled }) => useAutosave(value, save, { delay: 10, enabled, resetKey: 'note-1' }),
      { initialProps: { value: 'empty', enabled: false } },
    );

    rerender({ value: 'loaded body', enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(save).not.toHaveBeenCalled();
  });

  it('saves a real edit made after seeding', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ value, enabled }) => useAutosave(value, save, { delay: 10, enabled, resetKey: 'note-1' }),
      { initialProps: { value: 'empty', enabled: false } },
    );

    rerender({ value: 'loaded body', enabled: true });
    rerender({ value: 'loaded body, edited', enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('loaded body, edited');
  });

  it('re-primes when the note changes, so switching notes saves nothing', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    // Mirrors the workspace again: while the draft still holds the outgoing note's text,
    // `draftFor === noteId` is false and autosave is disabled. It re-enables only once
    // the incoming note has seeded the draft, which must not count as an edit.
    const { rerender } = renderHook(
      ({ value, resetKey, enabled }) => useAutosave(value, save, { delay: 10, enabled, resetKey }),
      { initialProps: { value: 'first body', resetKey: 'note-1', enabled: true } },
    );

    // Navigate: new id, draft not yet reseeded, so autosave is off.
    rerender({ value: 'first body', resetKey: 'note-2', enabled: false });
    // The incoming note seeds the draft and autosave comes back on.
    rerender({ value: 'second body', resetKey: 'note-2', enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(save).not.toHaveBeenCalled();
  });

  /*
     The baseline moves with each save. Left at the seed, a body that came back to exactly
     its loaded text after a save looked like "no edit" and was never sent, so the server
     kept the intermediate version. Attaching a file makes that ordinary: the upload's
     placeholder autosaves, then abandoning the upload restores the seed.
  */
  it('saves a value that returns to the seed once something else was saved in between', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'note-1' }),
      { initialProps: { value: 'seed' } },
    );

    rerender({ value: 'seed with placeholder' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(save).toHaveBeenLastCalledWith('seed with placeholder');

    rerender({ value: 'seed' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith('seed');
  });

  it('answers the last landed value from committed, not the seed', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'note-1' }),
      { initialProps: { value: 'seed' } },
    );

    expect(result.current.committed()).toBe('seed');
    rerender({ value: 'edited' });
    expect(result.current.committed()).toBe('seed');
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.committed()).toBe('edited');
  });

  it('saves an edit to the second note, so re-priming does not disable autosave', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ value, resetKey, enabled }) => useAutosave(value, save, { delay: 10, enabled, resetKey }),
      { initialProps: { value: 'first body', resetKey: 'note-1', enabled: true } },
    );

    rerender({ value: 'first body', resetKey: 'note-2', enabled: false });
    rerender({ value: 'second body', resetKey: 'note-2', enabled: true });
    rerender({ value: 'second body, edited', resetKey: 'note-2', enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('second body, edited');
  });
});

/**
 * Switching notes is not an unmount. The hook used to clear the debounce timer and leave
 * the outgoing edit in `pending`, then either drop it when the incoming note was edited
 * or flush it with the incoming note's save, writing one note's body onto another.
 */
describe('useAutosave note switches', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('flushes an unsaved edit to the note it was typed in, not the one just opened', async () => {
    const saveFirst = vi.fn().mockResolvedValue(undefined);
    const saveSecond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ value, resetKey, enabled, save }) =>
        useAutosave(value, save, { delay: 800, enabled, resetKey }),
      {
        initialProps: {
          value: 'first body',
          resetKey: 'note-1',
          enabled: true,
          save: saveFirst,
        },
      },
    );

    rerender({
      value: 'first body, edited',
      resetKey: 'note-1',
      enabled: true,
      save: saveFirst,
    });
    // Navigate before the debounce fires, the way clicking another note does.
    rerender({
      value: 'first body, edited',
      resetKey: 'note-2',
      enabled: false,
      save: saveSecond,
    });
    rerender({
      value: 'second body',
      resetKey: 'note-2',
      enabled: true,
      save: saveSecond,
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(saveFirst).toHaveBeenCalledTimes(1);
    expect(saveFirst).toHaveBeenCalledWith('first body, edited');
    expect(saveSecond).not.toHaveBeenCalled();
  });

  it('does not write the outgoing edit onto the incoming note if the tab hides after the switch', async () => {
    const saveFirst = vi.fn().mockResolvedValue(undefined);
    const saveSecond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ value, resetKey, enabled, save }) =>
        useAutosave(value, save, { delay: 800, enabled, resetKey }),
      {
        initialProps: {
          value: 'first body',
          resetKey: 'note-1',
          enabled: true,
          save: saveFirst,
        },
      },
    );

    rerender({
      value: 'first body, edited',
      resetKey: 'note-1',
      enabled: true,
      save: saveFirst,
    });
    rerender({
      value: 'first body, edited',
      resetKey: 'note-2',
      enabled: false,
      save: saveSecond,
    });
    rerender({
      value: 'second body',
      resetKey: 'note-2',
      enabled: true,
      save: saveSecond,
    });

    await act(async () => {
      await Promise.resolve();
    });
    saveFirst.mockClear();

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    expect(saveFirst).not.toHaveBeenCalled();
    expect(saveSecond).not.toHaveBeenCalled();
  });
});

describe('useAutosave in-flight failure', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not replace a newer edit with the snapshot that just failed to save', async () => {
    let finishFirst!: (ok: boolean) => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            finishFirst = (ok) => (ok ? resolve() : reject(new Error('network')));
          }),
      )
      .mockResolvedValue(undefined);

    const { rerender, result } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'note-1' }),
      { initialProps: { value: 'seed' } },
    );

    rerender({ value: 'first edit' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(save).toHaveBeenCalledTimes(1);

    rerender({ value: 'second edit' });
    await act(async () => {
      finishFirst(false);
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.flush();
    });

    expect(save).toHaveBeenLastCalledWith('second edit');
    expect(save.mock.calls.at(-1)?.[0]).not.toBe('first edit');
  });

  it('still sends the outgoing note’s last edit when switching notes mid-save', async () => {
    // Saves go one at a time, so a slow save holds the next one back; the switch must
    // take the outgoing edit then, before typing in the next note can take its place.
    const sent: string[] = [];
    let releaseFirst!: () => void;
    let n = 0;
    const saveFor = (note: string) => async (v: string) => {
      sent.push(`${note}:${v}`);
      if (++n === 1) await new Promise<void>((r) => (releaseFirst = r));
    };
    const { rerender } = renderHook(
      ({ value, key }) => useAutosave(value, saveFor(key), { delay: 10, resetKey: key }),
      { initialProps: { value: 'A0', key: 'A' } },
    );
    rerender({ value: 'A1', key: 'A' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    rerender({ value: 'A2', key: 'A' });
    rerender({ value: 'B0', key: 'B' });
    rerender({ value: 'B1', key: 'B' });
    await act(async () => {
      releaseFirst();
      await Promise.resolve();
      vi.advanceTimersByTime(50);
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(sent).toEqual(['A:A1', 'A:A2', 'B:B1']);
  });
});

/**
 * A flush that turns out to have nothing to write must not claim it saved.
 *
 * The debounce fires on time elapsed rather than on a change, so a draft can reach the
 * save identical to what the server already holds: typing a space and deleting it is the
 * ordinary way. The callers diff before sending and answer `'unchanged'`; without that,
 * their early return looked exactly like a successful write and the head flashed "Saved"
 * for a save that never left the browser.
 *
 * The value here is an object, because that is what the workspace holds: a draft rebuilt
 * on every keystroke. The hook's own `Object.is` guard only catches a value handed back
 * by identity (a refetch), so a draft that returns to the stored *content* in a fresh
 * object still reaches the save, and only the save can tell there is nothing in it. (The
 * embed's body is a plain string and so is caught earlier, which is why that path never
 * flashed.)
 */
describe('useAutosave with nothing to save', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  interface Draft {
    body: string;
  }

  /** Drives the hook the way the workspace does: off until loaded, then seeded. */
  function seeded(save: (value: Draft) => Promise<void | 'unchanged'>) {
    const view = renderHook(
      ({ value, enabled }) => useAutosave(value, save, { delay: 10, enabled, resetKey: 'note-1' }),
      { initialProps: { value: { body: 'empty' } as Draft, enabled: false } },
    );
    view.rerender({ value: { body: 'Line one' }, enabled: true });
    return view;
  }

  it('does not say "saved" when the save reports it wrote nothing', async () => {
    const save = vi.fn().mockResolvedValue('unchanged');
    const { result, rerender } = seeded(save);

    // A space typed and taken back out: the draft moved, so the debounce fires...
    rerender({ value: { body: 'Line one ' }, enabled: true });
    rerender({ value: { body: 'Line one' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    // ...the save is consulted, and answers that there was nothing to write.
    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('still says "saved" when the save actually wrote', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = seeded(save);

    rerender({ value: { body: 'Line two' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    expect(save).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('saved');
  });

  it('clears the "unsaved" left by a round-trip rather than leaving it on screen', async () => {
    const save = vi.fn().mockResolvedValue('unchanged');
    const { result, rerender } = seeded(save);

    rerender({ value: { body: 'Line one!' }, enabled: true });
    // Mid-debounce the head honestly says there is unsaved work.
    expect(result.current.state).toBe('dirty');

    rerender({ value: { body: 'Line one' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });

    // And once the save reports nothing to write, there is nothing outstanding to warn about.
    expect(result.current.state).toBe('idle');
  });

  it('reports an error even when the previous flush wrote nothing', async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce('unchanged')
      .mockRejectedValueOnce(new Error('network down'));
    const { result, rerender } = seeded(save);

    rerender({ value: { body: 'Line one ' }, enabled: true });
    rerender({ value: { body: 'Line one' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.state).toBe('idle');

    // A failure after a no-op must still surface; the no-op path must not swallow it.
    rerender({ value: { body: 'Line three' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe('network down');
  });

  it('leaves the state settled and still saves the next real edit', async () => {
    const save = vi
      .fn<(value: Draft) => Promise<void | 'unchanged'>>()
      .mockResolvedValue('unchanged');
    const { result, rerender } = seeded(save);

    rerender({ value: { body: 'Line one ' }, enabled: true });
    rerender({ value: { body: 'Line one' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.state).toBe('idle');

    /*
       A further draft object holding that same content still reaches the save: the
       baseline compares by identity, so only a value handed back by reference (a refetch)
       is skipped here. The save answers 'unchanged' again and nothing goes to the network,
       which is the property that matters: the workspace only rebuilds its draft on a
       keystroke, so this is not a render loop.
    */
    rerender({ value: { body: 'Line one' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(result.current.state).toBe('idle');

    // And a genuine edit after any number of no-ops still saves.
    save.mockResolvedValue(undefined);
    rerender({ value: { body: 'Line four' }, enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(save).toHaveBeenLastCalledWith({ body: 'Line four' });
    expect(result.current.state).toBe('saved');
  });
});

/**
 * A save refused because the note changed elsewhere is held like any failed save (the
 * typing must not be lost) but reported as `conflict`, which the editor answers with a
 * choice rather than a retry. `discard` is the "Reload" half of that choice: the held
 * value is dropped, and re-seeding afterwards must not flush it on the way out.
 */
describe('useAutosave conflicts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const refused = Object.assign(new Error('changed'), { refused: true });
  const isConflict = (err: unknown) => (err as { refused?: boolean }).refused === true;

  it('reports a refused save as a conflict and keeps it for the next flush', async () => {
    const save = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'n', isConflict }),
      { initialProps: { value: 'seed' } },
    );
    rerender({ value: 'typed' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(result.current.state).toBe('conflict');

    await act(async () => {
      await result.current.flush();
    });
    expect(save).toHaveBeenLastCalledWith('typed');
    expect(result.current.state).toBe('saved');
  });

  it('still calls any other failure an error', async () => {
    const save = vi.fn().mockRejectedValue(new Error('offline'));
    const { result, rerender } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'n', isConflict }),
      { initialProps: { value: 'seed' } },
    );
    rerender({ value: 'typed' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(result.current.state).toBe('error');
  });

  it('discards the held value, so re-seeding does not send it', async () => {
    const save = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(undefined);
    const { result, rerender } = renderHook(
      ({ value, resetKey }) => useAutosave(value, save, { delay: 10, resetKey, isConflict }),
      { initialProps: { value: 'seed', resetKey: 'n:0' } },
    );
    rerender({ value: 'typed', resetKey: 'n:0' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(save).toHaveBeenCalledTimes(1);

    act(() => result.current.discard());
    expect(result.current.state).toBe('idle');
    // What Reload does next: the other version, as a new seed.
    rerender({ value: 'theirs', resetKey: 'n:1' });
    await act(async () => {
      vi.advanceTimersByTime(50);
      await result.current.flush();
    });
    expect(save).toHaveBeenCalledTimes(1);
  });
});

/*
   A save's answer moves the baseline only for the note the save was typed in. Read off
   the baseline as the save started, that went wrong for a save that had waited behind
   another: by the time it started, the baseline was already the next note's.
*/
describe('useAutosave after a switch with two saves of the old note still to land', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('does not hand the old note’s text to the new note as its baseline', async () => {
    let land: () => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
      .mockResolvedValue(undefined);
    const { rerender } = renderHook(({ value, resetKey }) => useAutosave(value, save, { delay: 10, resetKey }), {
      initialProps: { value: 'one', resetKey: 'note-1' },
    });

    rerender({ value: 'one, edited', resetKey: 'note-1' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    // A second edit, still waiting when the note changes: it goes out behind the first.
    rerender({ value: 'one, edited twice', resetKey: 'note-1' });
    rerender({ value: 'two', resetKey: 'note-2' });
    await act(async () => {
      land();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(save.mock.calls.map((c) => c[0])).toEqual(['one, edited', 'one, edited twice']);

    // The new note's first edit is still an edit of "two".
    rerender({ value: 'two, edited', resetKey: 'note-2' });
    rerender({ value: 'two', resetKey: 'note-2' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(save).toHaveBeenCalledTimes(2);
  });
});

/*
   A value put back to exactly the baseline. A draft that is an object never does this
   (every edit is a new one), but a string does: a notebook's name typed and taken back.
   "Same as the baseline" was read as "nothing to do" whatever had happened in between.
*/
describe('useAutosave with a value put back to what it was', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves it when the edit it takes back is already on its way', async () => {
    let land: () => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
      .mockResolvedValue(undefined);
    const { rerender } = renderHook(({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'nb-1' }), {
      initialProps: { value: 'Acme' },
    });

    rerender({ value: 'Acme 2' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(save).toHaveBeenCalledWith('Acme 2');
    rerender({ value: 'Acme' });
    await act(async () => {
      land();
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith('Acme');
  });

  it('does not put the edit back when its save fails after it was taken back', async () => {
    let fail: (err: Error) => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
      .mockResolvedValue(undefined);
    const { rerender } = renderHook(({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'nb-1' }), {
      initialProps: { value: 'Acme' },
    });

    rerender({ value: 'Acme 2' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    rerender({ value: 'Acme' });
    await act(async () => {
      fail(new Error('offline'));
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(save.mock.calls.map((c) => c[0])).toEqual(['Acme 2', 'Acme']);
  });

  it('writes nothing for one taken back while the note before it is still saving', async () => {
    // The save that is out is another note's. It says nothing about this one, and
    // counting it would save a note that was typed in and put right before the delay.
    let land: () => void = () => {};
    const save = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
      .mockResolvedValue(undefined);
    const { rerender } = renderHook(({ value, resetKey }) => useAutosave(value, save, { delay: 10, resetKey }), {
      initialProps: { value: 'Acme', resetKey: 'nb-1' },
    });

    rerender({ value: 'Acme 2', resetKey: 'nb-1' });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    rerender({ value: 'Globex', resetKey: 'nb-2' });
    rerender({ value: 'Globex 2', resetKey: 'nb-2' });
    rerender({ value: 'Globex', resetKey: 'nb-2' });
    await act(async () => {
      land();
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(save.mock.calls.map((c) => c[0])).toEqual(['Acme 2']);
  });

  it('forgets an edit taken back before it was sent, and writes nothing on leaving', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender, unmount } = renderHook(
      ({ value }) => useAutosave(value, save, { delay: 10, resetKey: 'nb-1' }),
      { initialProps: { value: 'Acme' } },
    );

    rerender({ value: 'Acme 2' });
    expect(result.current.state).toBe('dirty');
    rerender({ value: 'Acme' });
    expect(result.current.state).toBe('idle');
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(save).not.toHaveBeenCalled();
  });
});
