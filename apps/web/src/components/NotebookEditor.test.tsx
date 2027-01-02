import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
} from '@tanstack/react-router';
import type { FieldDef, NotebookView } from '@unbent/shared';
import { keys } from '../queries.js';
import * as api from '../notes-api.js';
import * as actions from '../store/actions.js';
import { NotebookEditor } from './NotebookEditor.js';

/**
 * The management page, rendered against seeded queries and a real router. What is worth
 * pinning without a server: that each row offers its type and its order, that the ends
 * of the list cannot move past themselves, that a select field gets its options editor,
 * and that a delete names what it will take.
 */

/** A select's value; the DOM typings here will not cast an HTMLElement to a select directly. */
const selectValue = (label: string) => (screen.getByLabelText(label) as unknown as { value: string }).value;

const fields: FieldDef[] = [
  { id: 'f1', notebookId: 'nb1', name: 'Merchant', type: 'text', options: [], scale: null, currency: null, position: 0, valueCount: 12 },
  { id: 'f2', notebookId: 'nb1', name: 'Category', type: 'select', options: ['Food', 'Travel'], scale: null, currency: null, position: 1, valueCount: 0 },
  { id: 'f3', notebookId: 'nb1', name: 'Amount', type: 'number', options: [], scale: null, currency: null, position: 2 },
];

const rating: FieldDef = {
  id: 'f4',
  notebookId: 'nb1',
  name: 'Stars',
  type: 'number',
  options: [],
  scale: { max: 10, step: 0.5 },
  currency: null,
  position: 0,
  valueCount: 5,
};

function mount(seed: FieldDef[] = fields, emoji: string | null = null, views: NotebookView[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(keys.notebookFieldCounts('nb1'), seed);
  client.setQueryData(keys.views(), views);
  client.setQueryData(keys.notebooks(), {
    notebooks: [{ id: 'nb1', name: 'Receipts', count: 3, fields: seed.length, purpose: null, emoji }],
    unfiled: 0,
  });

  const onChanged = vi.fn();
  const onDeleted = vi.fn();
  const rootRoute = createRootRoute({
    component: () => (
      <NotebookEditor notebookId="nb1" onChanged={onChanged} onDeleted={onDeleted} />
    ),
  });
  const notebooksRoute = createRoute({ getParentRoute: () => rootRoute, path: '/settings/notebooks' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([notebooksRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const { unmount } = render(
    <QueryClientProvider client={client}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
  return { client, onChanged, onDeleted, unmount };
}

describe('NotebookEditor', () => {
  beforeAll(() => {
    vi.stubGlobal('scrollTo', () => {});
  });
  beforeEach(() => {
    vi.spyOn(api, 'previewFieldConversion');
    vi.spyOn(api, 'updateNotebookField');
    vi.spyOn(api, 'countOptionUsage');
    vi.spyOn(api, 'removeNotebookFieldOption');
    vi.spyOn(api, 'editNotebookFieldOptions');
    vi.spyOn(api, 'updateNotebook').mockResolvedValue(undefined);
    vi.spyOn(api, 'deleteNotebook').mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('names the notebook and lists its fields with their types and value counts', async () => {
    mount();
    expect(await screen.findByText('Edit Receipts')).toBeTruthy();
    expect(screen.getByText('Merchant')).toBeTruthy();
    expect(selectValue('Type of Merchant')).toBe('text');
    expect(selectValue('Type of Amount')).toBe('number');
    expect(document.querySelector('[data-tip="12 notes with a value"]')?.textContent).toBe('12');
  });

  it('autosaves a name change once, and not a name typed back to itself', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;
    expect(field.value).toBe('Receipts');

    // A real change autosaves after the debounce settles.
    fireEvent.change(field, { target: { value: 'Invoices' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { name: 'Invoices' }));
    expect(api.updateNotebook).toHaveBeenCalledTimes(1);

    // Pressing Enter commits at once rather than waiting the debounce out again, but the
    // draft has not changed since the save, so it is a no-op, not a second write.
    fireEvent.keyDown(field, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.updateNotebook).toHaveBeenCalledTimes(1);
  });

  /*
     Escape used to put back `savedName` from the notebooks query. After a rename the
     field says Saved, and the query still holds the previous name until the change feed
     arrives (onChanged only invalidates; this mount never refetches). Putting that back
     sent it as a new edit and undid the rename the field had just confirmed.
  */
  it('does not undo a landed rename when Escape is pressed', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Invoices' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { name: 'Invoices' }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());

    fireEvent.keyDown(field, { key: 'Escape' });
    await new Promise((r) => setTimeout(r, 1000));

    expect(api.updateNotebook).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('Invoices');
  });

  it('puts the name back on Escape before the rename has saved', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Invoices' } });
    fireEvent.keyDown(field, { key: 'Escape' });

    expect(field.value).toBe('Receipts');
    await new Promise((r) => setTimeout(r, 1000));
    expect(api.updateNotebook).not.toHaveBeenCalled();
  });

  it('puts Escape back to the landed name, not the query, after a further edit', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Invoices' } });
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    fireEvent.change(field, { target: { value: 'Bills' } });
    fireEvent.keyDown(field, { key: 'Escape' });

    expect(field.value).toBe('Invoices');
    await new Promise((r) => setTimeout(r, 1000));
    expect(api.updateNotebook).toHaveBeenCalledTimes(1);
    expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { name: 'Invoices' });
  });

  /*
     The hook queues the revert behind the save still out, and it runs with the render it
     was typed in, where the saved name is still the old one. Measured against that, the
     revert looked like no change and the server kept the name that had been taken back.
  */
  it('saves a name put back while the rename is still on its way', async () => {
    let land: () => void = () => {};
    vi.mocked(api.updateNotebook).mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Receipts 2' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledTimes(1), { timeout: 3000 });
    fireEvent.change(field, { target: { value: 'Receipts' } });
    await act(async () => land());

    await waitFor(() => expect(api.updateNotebook).toHaveBeenLastCalledWith('nb1', { name: 'Receipts' }), { timeout: 3000 });
    expect(api.updateNotebook).toHaveBeenCalledTimes(2);
  });

  it('sends the name put back even when the rename it follows failed', async () => {
    // The rename may have landed with only its answer lost, so what the server holds is
    // not known, and the name on screen is sent rather than assumed to be there already.
    let fail: (err: Error) => void = () => {};
    vi.mocked(api.updateNotebook).mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)));
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Receipts 2' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledTimes(1), { timeout: 3000 });
    fireEvent.change(field, { target: { value: 'Receipts' } });
    await act(async () => fail(new Error('offline')));

    await waitFor(() => expect(api.updateNotebook).toHaveBeenLastCalledWith('nb1', { name: 'Receipts' }), { timeout: 3000 });
  });

  it('does not take a space typed after the name for an edit', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Receipts ' } });
    expect(field.value).toBe('Receipts ');
    expect(screen.queryByText('Unsaved')).toBeNull();
    await new Promise((r) => setTimeout(r, 1000));
    expect(api.updateNotebook).not.toHaveBeenCalled();
  });

  it('still knows its own rename when a refresh brings only a new purpose', async () => {
    const { client } = mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Receipts 2' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { name: 'Receipts 2' }), { timeout: 3000 });
    // A pull read before the rename and applied after it: the purpose is news, the name is old.
    await act(async () => {
      client.setQueryData(keys.notebooks(), {
        notebooks: [{ id: 'nb1', name: 'Receipts', count: 3, fields: fields.length, purpose: 'Things bought', emoji: null }],
        unfiled: 0,
      });
    });
    fireEvent.change(field, { target: { value: 'Receipts' } });

    await waitFor(() => expect(api.updateNotebook).toHaveBeenLastCalledWith('nb1', { name: 'Receipts' }), { timeout: 3000 });
  });

  it('saves a purpose put back while its save is still on its way', async () => {
    let land: () => void = () => {};
    vi.mocked(api.updateNotebook).mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
    mount();
    const field = (await screen.findByLabelText(/^Purpose/)) as HTMLTextAreaElement;

    fireEvent.change(field, { target: { value: 'Things bought' } });
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledTimes(1), { timeout: 3000 });
    fireEvent.change(field, { target: { value: '' } });
    await act(async () => land());

    await waitFor(() => expect(api.updateNotebook).toHaveBeenLastCalledWith('nb1', { purpose: null }), { timeout: 3000 });
  });

  it('shows the note editor save words as the name is edited', async () => {
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    // Idle to start: nothing touched, nothing announced.
    expect(screen.queryByText('Unsaved')).toBeNull();
    expect(screen.queryByText('Saved')).toBeNull();

    // A keystroke reads as Unsaved at once, before the debounced write…
    fireEvent.change(field, { target: { value: 'Invoices' } });
    expect(screen.getByText('Unsaved')).toBeTruthy();

    // …and settles on Saved once it lands.
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
  });

  it('shows Save failed when a rename clashes', async () => {
    vi.mocked(api.updateNotebook).mockRejectedValueOnce(
      new Error('A notebook with that name already exists.'),
    );
    mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    fireEvent.change(field, { target: { value: 'Home' } });
    await waitFor(() => expect(screen.getByText('Save failed')).toBeTruthy());
    // The actionable message rides alongside the indicator.
    expect(screen.getByText('A notebook with that name already exists.')).toBeTruthy();
  });

  /*
   * The emoji is a choice, not typing, so it is written the moment it is made, and shown
   * the same moment, before the write returns, so the square never shows the old picture
   * while the list refetches behind it. Remove stands in for a pick here: choosing a cell
   * needs frimousse's measured grid, which jsdom cannot lay out (see EmojiField.test).
   */
  it('saves an emoji change at once, and shows it before the save returns', async () => {
    // What frimousse needs to open without a layout or a network, put back by hand after:
    // `unstubAllGlobals` would also take away the suite's own `scrollTo`.
    const { ResizeObserver: realObserver, fetch: realFetch } = globalThis;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => {}));
    let finish: () => void = () => {};
    vi.mocked(api.updateNotebook).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    try {
      mount(fields, '🧾');

      fireEvent.click(await screen.findByRole('button', { name: 'Change the emoji for Receipts' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

      expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { emoji: null });
      // Still in flight, and already the book.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Choose an emoji for Receipts' })).toBeTruthy(),
      );
    } finally {
      finish();
      globalThis.ResizeObserver = realObserver;
      globalThis.fetch = realFetch;
    }
  });

  it('flushes a pending name edit when the editor unmounts, so leaving does not lose it', async () => {
    const { unmount } = mount();
    const field = (await screen.findByLabelText('Notebook name')) as HTMLInputElement;

    // Type but do not wait for the debounce, then leave, as clicking a nav link would.
    fireEvent.change(field, { target: { value: 'Ledger' } });
    expect(api.updateNotebook).not.toHaveBeenCalled();
    unmount();

    // The unmount flush writes the edit rather than dropping it: the whole reason the
    // name and purpose use the autosave hook rather than a blur handler.
    await waitFor(() => expect(api.updateNotebook).toHaveBeenCalledWith('nb1', { name: 'Ledger' }));
  });

  it('deletes the notebook from its own page and leaves for the list', async () => {
    const { onDeleted } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete notebook' }));
    // The confirm opens as its own labelled region; its "Delete notebook" is a second button
    // with the same words, so reach the one inside the confirm rather than the trigger.
    const confirm = await screen.findByRole('group', { name: 'Confirm delete notebook' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete notebook' }));
    await waitFor(() =>
      expect(api.deleteNotebook).toHaveBeenCalledWith('nb1', { trashNotes: false }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  });

  it('cannot move the first field up or the last one down', async () => {
    mount();
    await screen.findByText('Merchant');
    expect((screen.getByLabelText('Move Merchant up') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Move Merchant down') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Move Amount down') as HTMLButtonElement).disabled).toBe(true);
  });

  /*
     The fields are read from the device's library, which hears of a new order from the
     change feed a beat after the request. A refetch in between answers the old order;
     the rows must not jump back to it and then forward again.
  */
  it('keeps a moved field where it was put while the library still has the old order', async () => {
    vi.spyOn(api, 'reorderNotebookFields').mockResolvedValue(undefined);
    const { client, onChanged } = mount();
    // The refetch `onChanged` sets off, answered from a library the feed has not reached.
    onChanged.mockImplementation(() => client.setQueryData(keys.notebookFieldCounts('nb1'), [...fields]));
    const names = () => screen.getAllByLabelText(/^Type of /).map((el) => el.getAttribute('aria-label'));

    fireEvent.click(await screen.findByLabelText('Move Amount up'));
    await waitFor(() => expect(api.reorderNotebookFields).toHaveBeenCalledWith('nb1', ['f1', 'f3', 'f2']));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(names()).toEqual(['Type of Merchant', 'Type of Amount', 'Type of Category']);

    // The feed arrives with the new order; from then on the list follows the query again.
    const moved = [fields[0]!, fields[2]!, fields[1]!];
    // The query's observers hear of a change on a timer, not a microtask.
    const answer = async (list: FieldDef[]) =>
      act(async () => {
        client.setQueryData(keys.notebookFieldCounts('nb1'), list);
        await new Promise((r) => setTimeout(r, 10));
      });
    await answer(moved);
    expect(names()).toEqual(['Type of Merchant', 'Type of Amount', 'Type of Category']);
    await answer([...fields]);
    expect(names()).toEqual(['Type of Merchant', 'Type of Category', 'Type of Amount']);
  });

  it('gives a select field an editor for its options, and only a select field', async () => {
    mount();
    await screen.findByText('Category');
    expect(screen.getByLabelText('Remove option Food')).toBeTruthy();
    expect(screen.getByLabelText('Remove option Travel')).toBeTruthy();
    // One editor for the one select field; the new-field form only shows one for a select.
    expect(screen.getAllByLabelText('Add a option')).toHaveLength(1);
  });

  /*
     Reordering an option sends the whole list in its new order as a `replace` edit: the
     same write an add makes, on the route a rename goes through. Order is the only thing
     the picker shows them in, so it is a real edit, not cosmetic.
  */
  it('writes the reordered options when an option is nudged', async () => {
    vi.mocked(api.editNotebookFieldOptions).mockResolvedValue({
      field: { ...fields[1]!, options: ['Travel', 'Food'] },
      renamed: [],
      removed: [],
      added: [],
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Move option Travel earlier'));
    await waitFor(() =>
      expect(api.editNotebookFieldOptions).toHaveBeenCalledWith('nb1', 'f2', { replace: ['Travel', 'Food'] }),
    );
  });

  it('cannot move the first option earlier or the last one later', async () => {
    mount();
    await screen.findByText('Category');
    expect((screen.getByLabelText('Move option Food earlier') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Move option Travel later') as HTMLButtonElement).disabled).toBe(true);
  });

  /*
     Removing an option that no note uses is not a data-loss edit, so it writes straight
     through the removal endpoint without a prompt, the routine tidying case.
  */
  it('removes an unused option without asking', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(0);
    vi.mocked(api.removeNotebookFieldOption).mockResolvedValue({
      field: { ...fields[1]!, options: ['Travel'] },
      cleared: 0,
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Remove option Food'));
    await waitFor(() =>
      expect(api.removeNotebookFieldOption).toHaveBeenCalledWith('nb1', 'f2', 'Food', false),
    );
    // No dialog, and the generic field update is never used for a removal.
    expect(screen.queryByText('Confirm remove option')).toBeNull();
    expect(api.updateNotebookField).not.toHaveBeenCalledWith('nb1', 'f2', { options: ['Travel'] });
  });

  /*
     Removing an option notes still hold asks first, names the count, and (the default)
     keeps those values, which the server does when `clear` is false.
  */
  it('asks before removing an option in use and keeps values by default', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(3);
    vi.mocked(api.removeNotebookFieldOption).mockResolvedValue({
      field: { ...fields[1]!, options: ['Travel'] },
      cleared: 0,
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Remove option Food'));
    await waitFor(() => expect(screen.getByText(/3 notes still use it/)).toBeTruthy());
    // Nothing is removed while the question is open.
    expect(api.removeNotebookFieldOption).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Keep values'));
    await waitFor(() =>
      expect(api.removeNotebookFieldOption).toHaveBeenCalledWith('nb1', 'f2', 'Food', false),
    );
  });

  it('clears an option from its notes when that is chosen', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(3);
    vi.mocked(api.removeNotebookFieldOption).mockResolvedValue({
      field: { ...fields[1]!, options: ['Travel'] },
      cleared: 3,
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Remove option Food'));
    await waitFor(() => expect(screen.getByText('Clear from 3 notes')).toBeTruthy());
    fireEvent.click(screen.getByText('Clear from 3 notes'));
    await waitFor(() =>
      expect(api.removeNotebookFieldOption).toHaveBeenCalledWith('nb1', 'f2', 'Food', true),
    );
  });

  it('does not remove the option when the prompt is cancelled', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(3);
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Remove option Food'));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Confirm remove option' })).toBeTruthy());
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Confirm remove option' })).toBeNull());
    expect(api.removeNotebookFieldOption).not.toHaveBeenCalled();
  });

  it('dismisses the removal popover on a click outside it', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(3);
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByLabelText('Remove option Food'));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Confirm remove option' })).toBeTruthy());
    // A pointer down anywhere outside the popover closes it, like any popover.
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Confirm remove option' })).toBeNull());
    expect(api.removeNotebookFieldOption).not.toHaveBeenCalled();
  });

  /*
     A rename is sent as a rename, not as the whole list without the old name and with the
     new one: that remove-and-add left the notes holding the old name on a value the field
     no longer offered, and the rename route moves them.
  */
  it('renames an option in place through the option edit, not the whole list', async () => {
    vi.mocked(api.editNotebookFieldOptions).mockResolvedValue({
      field: { ...fields[1]!, options: ['Meals', 'Travel'] },
      renamed: [{ from: 'Food', to: 'Meals', notes: 4 }],
      removed: [],
      added: [],
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByRole('button', { name: 'Rename or recolour option Food' }));
    const input = screen.getByRole('textbox', { name: 'Rename option Food' });
    fireEvent.change(input, { target: { value: 'Meals' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(api.editNotebookFieldOptions).toHaveBeenCalledWith('nb1', 'f2', {
        rename: [{ from: 'Food', to: 'Meals' }],
      }),
    );
    expect(api.updateNotebookField).not.toHaveBeenCalled();
    expect(api.removeNotebookFieldOption).not.toHaveBeenCalled();
  });

  it('recolours an option from the swatches beside its rename, by name, leaving the list alone', async () => {
    const updateField = vi.spyOn(api, 'updateNotebookField').mockResolvedValue({ field: fields[1]!, cleared: 0 });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByRole('button', { name: 'Rename or recolour option Food' }));
    const swatches = screen.getByRole('radiogroup', { name: 'Colour of the option Food' });
    expect(within(swatches).getAllByRole('radio')).toHaveLength(10);
    fireEvent.click(within(swatches).getByRole('radio', { name: 'Green' }));
    await waitFor(() => expect(updateField).toHaveBeenCalledWith('nb1', 'f2', { optionColors: { Food: 3 } }));
    // The word stays a field: a pick is not the end of the rename.
    expect(screen.getByRole('textbox', { name: 'Rename option Food' })).toBeTruthy();
  });

  /*
     Renaming onto an option that already exists would fold the two, which cannot be taken
     apart again: it asks, naming both and the notes that would move, and only the yes
     sends `merge`.
  */
  it('asks before a rename that would merge two options, and sends merge on yes', async () => {
    vi.mocked(api.countOptionUsage).mockResolvedValue(2);
    vi.mocked(api.editNotebookFieldOptions).mockResolvedValue({
      field: { ...fields[1]!, options: ['Travel'] },
      renamed: [{ from: 'Food', to: 'Travel', notes: 2 }],
      removed: [],
      added: [],
    });
    mount();
    await screen.findByText('Category');
    fireEvent.click(screen.getByRole('button', { name: 'Rename or recolour option Food' }));
    const input = screen.getByRole('textbox', { name: 'Rename option Food' });
    fireEvent.change(input, { target: { value: 'Travel' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const ask = await screen.findByRole('group', { name: 'Confirm merge options' });
    expect(ask.textContent).toContain('Merge Food into Travel?');
    expect(ask.textContent).toContain('2 notes with Food will show Travel instead');
    expect(api.editNotebookFieldOptions).not.toHaveBeenCalled();
    // The old name is back on its chip: nothing has changed until the answer.
    expect(screen.getByRole('button', { name: 'Rename or recolour option Food' }).textContent).toBe('Food');

    fireEvent.click(within(ask).getByText('Merge'));
    await waitFor(() =>
      expect(api.editNotebookFieldOptions).toHaveBeenCalledWith('nb1', 'f2', {
        rename: [{ from: 'Food', to: 'Travel' }],
        merge: true,
      }),
    );
  });

  it('sorts the options A–Z, and fades the action once they are', async () => {
    vi.mocked(api.editNotebookFieldOptions).mockResolvedValue({
      field: fields[1]!,
      renamed: [],
      removed: [],
      added: [],
    });
    mount([{ ...fields[1]!, options: ['Travel', 'Food'] }]);
    await screen.findByText('Category');
    fireEvent.click(screen.getByRole('button', { name: 'Sort A–Z' }));
    await waitFor(() =>
      expect(api.editNotebookFieldOptions).toHaveBeenCalledWith('nb1', 'f2', { sort: 'alpha' }),
    );
    cleanup();

    mount();
    await screen.findByText('Category');
    expect((screen.getByRole('button', { name: 'Sort A–Z' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks before deleting, naming how many notes lose a value', async () => {
    mount();
    await screen.findByText('Merchant');
    fireEvent.click(screen.getAllByText('Delete')[0]!);
    await waitFor(() => expect(screen.getByText('Its values on 12 notes will be deleted.')).toBeTruthy());
    expect(screen.getByText('Delete field')).toBeTruthy();

    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByText('Delete field')).toBeNull());

    fireEvent.click(screen.getAllByText('Delete')[1]!);
    await waitFor(() => expect(screen.getByText('No note has a value for it.')).toBeTruthy());
  });

  it('opens the rename in place and refuses a reserved name', async () => {
    mount();
    fireEvent.click(await screen.findByText('Merchant'));
    const input = screen.getByLabelText('Field name') as HTMLInputElement;
    expect(input.value).toBe('Merchant');
    fireEvent.change(input, { target: { value: 'title' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('That name belongs to the note itself')).toBeTruthy();
  });

  it('shows the options editor in the new-field form only for a select or a multi-select', async () => {
    mount([]);
    expect(await screen.findByText(/No fields yet/)).toBeTruthy();
    expect(screen.queryByLabelText('Add a option')).toBeNull();
    fireEvent.change(screen.getByLabelText('New field type'), { target: { value: 'select' } });
    expect(screen.getByLabelText('Add a option')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New field type'), { target: { value: 'multiselect' } });
    expect(screen.getByLabelText('Add a option')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New field type'), { target: { value: 'text' } });
    expect(screen.queryByLabelText('Add a option')).toBeNull();
  });

  it('gives a multi-select field the same options editor a select has', async () => {
    mount([
      ...fields,
      { id: 'f5', notebookId: 'nb1', name: 'Platforms', type: 'multiselect', options: ['PC', 'PS5'], scale: null, currency: null, position: 3 },
    ]);
    await screen.findByText('Platforms');
    expect(screen.getByLabelText('Remove option PC')).toBeTruthy();
    expect(screen.getByLabelText('Remove option PS5')).toBeTruthy();
    // One per field with options: the select, the multi-select, and none for the rest.
    expect(screen.getAllByLabelText('Add a option')).toHaveLength(2);
  });

  /*
     Tightening a rating used to PATCH immediately. The server cleared every value that
     no longer fit (a 7 on a scale dropped from 10 to 5, a 3.5 once half steps went)
     and the confirmation that a type change gets never ran. The tests below are that
     bug: the picker asks first, names the count, and writes only after Confirm.
  */
  /*
     A currency is display only, so a plain number becoming an amount clears nothing and
     writes without the preview a type change gets; the picker under the row changes it.
  */
  it('turns a plain number into an amount without asking, and lets the currency be changed', async () => {
    vi.mocked(api.updateNotebookField).mockResolvedValue({ field: { ...fields[2]!, currency: 'USD' }, cleared: 0 });
    mount();
    await screen.findByText('Amount');
    fireEvent.change(screen.getByLabelText('Type of Amount'), { target: { value: 'currency' } });
    await waitFor(() => expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f3', { currency: 'USD' }));
    expect(api.previewFieldConversion).not.toHaveBeenCalled();

    cleanup();
    mount([{ ...fields[2]!, currency: 'USD' }]);
    await screen.findByText('Amount');
    expect(selectValue('Type of Amount')).toBe('currency');
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'EUR' } });
    await waitFor(() => expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f3', { currency: 'EUR' }));
  });

  it('sends a currency with a new field picked as one', async () => {
    vi.spyOn(api, 'createNotebookField').mockResolvedValue({ ...fields[2]!, id: 'f9', name: 'Price', currency: 'USD' });
    mount([]);
    await screen.findByText(/No fields yet/);
    fireEvent.change(screen.getByLabelText('New field name'), { target: { value: 'Price' } });
    fireEvent.change(screen.getByLabelText('New field type'), { target: { value: 'currency' } });
    expect(screen.getByLabelText('Currency')).toBeTruthy();
    fireEvent.click(screen.getByText('Add field'));
    await waitFor(() =>
      expect(api.createNotebookField).toHaveBeenCalledWith('nb1', { name: 'Price', type: 'number', options: [], currency: 'USD' }),
    );
  });

  it('sends the year style with a new field picked as a year', async () => {
    vi.spyOn(api, 'createNotebookField').mockResolvedValue({ ...fields[2]!, id: 'f9', name: 'Tax year', style: 'year' });
    mount();
    await screen.findByText('Amount');
    fireEvent.change(screen.getByLabelText('New field name'), { target: { value: 'Tax year' } });
    fireEvent.change(screen.getByLabelText('New field type'), { target: { value: 'year' } });
    fireEvent.click(screen.getByText('Add field'));
    await waitFor(() =>
      expect(api.createNotebookField).toHaveBeenCalledWith('nb1', { name: 'Tax year', type: 'number', options: [], style: 'year' }),
    );
  });

  /*
     Gaining the style can clear (a 12.5 is no year), so it is previewed like a scale
     arriving; losing it cannot, so it writes at once like a currency.
  */
  it('asks before a number becomes a year, naming the values that are not whole', async () => {
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 4, incompatible: 1, scale: null });
    vi.mocked(api.updateNotebookField).mockResolvedValue({ field: { ...fields[2]!, style: 'year' }, cleared: 1 });
    mount();
    await screen.findByText('Amount');
    fireEvent.change(screen.getByLabelText('Type of Amount'), { target: { value: 'year' } });

    await screen.findByText((_, node) => node?.textContent === 'Change Amount to Year?');
    expect(api.previewFieldConversion).toHaveBeenCalledWith('nb1', 'f3', 'number', undefined, 'year');
    expect(screen.getByText("4 notes have a value. 1 of them isn't a whole number and will be cleared.")).toBeTruthy();
    fireEvent.click(screen.getByText('Change and clear 1 value'));
    await waitFor(() => expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f3', { type: 'number', style: 'year' }));
  });

  it('asks before an amount becomes a year, and takes the currency off', async () => {
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 2, incompatible: 1, scale: null });
    vi.mocked(api.updateNotebookField).mockResolvedValue({ field: { ...fields[2]!, style: 'year' }, cleared: 1 });
    mount([{ ...fields[2]!, currency: 'USD' }]);
    await screen.findByText('Amount');
    fireEvent.change(screen.getByLabelText('Type of Amount'), { target: { value: 'year' } });
    await screen.findByText((_, node) => node?.textContent === 'Change Amount to Year?');
    expect(api.previewFieldConversion).toHaveBeenCalledWith('nb1', 'f3', 'number', undefined, 'year');
    expect(api.updateNotebookField).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Change and clear 1 value'));
    await waitFor(() =>
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f3', { type: 'number', currency: null, style: 'year' }),
    );
  });

  it('turns a year back into a plain number without asking', async () => {
    vi.mocked(api.updateNotebookField).mockResolvedValue({ field: { ...fields[2]!, style: null }, cleared: 0 });
    mount([{ ...fields[2]!, style: 'year' }]);
    await screen.findByText('Amount');
    expect(selectValue('Type of Amount')).toBe('year');
    fireEvent.change(screen.getByLabelText('Type of Amount'), { target: { value: 'number' } });
    await waitFor(() => expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f3', { style: null }));
    expect(api.previewFieldConversion).not.toHaveBeenCalled();
  });

  it('asks before narrowing a rating, naming how many values will be cleared', async () => {
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 5, incompatible: 2, scale: { max: 5, step: 0.5 } });
    vi.mocked(api.updateNotebookField).mockResolvedValue({
      field: { ...rating, scale: { max: 5, step: 0.5 } },
      cleared: 2,
    });
    mount([rating]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Rating scale maximum'), { target: { value: '5' } });

    expect(await screen.findByText((_, node) => node?.textContent === 'Change Stars to out of 5?')).toBeTruthy();
    expect(screen.getByText('5 notes have a value. 2 of them can\'t be read that way and will be cleared.')).toBeTruthy();
    expect(screen.getByText('Change and clear 2 values')).toBeTruthy();
    expect(api.updateNotebookField).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Change and clear 2 values'));
    await waitFor(() =>
      // A tighten writes the scale alone, the same body `changeScale` sends when nothing
      // needs confirming: one intent, one shape.
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f4', { scale: { max: 5, step: 0.5 } }),
    );
  });

  it('does not write a narrower scale if the confirmation is cancelled', async () => {
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 5, incompatible: 2, scale: { max: 5, step: 0.5 } });
    mount([rating]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Rating scale maximum'), { target: { value: '5' } });
    await screen.findByText((_, node) => node?.textContent === 'Change Stars to out of 5?');
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByText((_, node) => node?.textContent === 'Change Stars to out of 5?')).toBeNull());
    expect(api.updateNotebookField).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Rating scale maximum') as unknown as { value: string }).value).toBe('10');
    // The checkbox draws from the same `field.scale`, so it snaps back with the select.
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('asks before dropping half steps', async () => {
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 5, incompatible: 1, scale: { max: 10, step: 1 } });
    mount([rating]);
    await screen.findByText('Stars');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(await screen.findByText((_, node) => node?.textContent === 'Drop half steps on Stars?')).toBeTruthy();
    expect(api.updateNotebookField).not.toHaveBeenCalled();
  });

  /*
     A plain number gaining a scale is a type change in the picker's terms, not a tighten:
     `field.scale` is null, so the confirm keeps sending `type` and the field is written as
     a rating rather than just re-scaled.
  */
  it('still sends the type when a plain number becomes a rating', async () => {
    const plain: FieldDef = { ...rating, scale: null };
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 4, incompatible: 1, scale: { max: 5, step: 0.5 } });
    vi.mocked(api.updateNotebookField).mockResolvedValue({
      field: { ...plain, scale: { max: 5, step: 0.5 } },
      cleared: 1,
    });
    mount([plain]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Type of Stars'), { target: { value: 'rating' } });

    await screen.findByText((_, node) => node?.textContent === 'Change Stars to a rating out of 5?');
    expect(
      screen.getByText("4 notes have a value. 3 fit a rating out of 5 and keep their number; 1 can't be a rating from 1 to 5 and will be cleared."),
    ).toBeTruthy();
    fireEvent.click(screen.getByText('Change and clear 1 value'));
    await waitFor(() =>
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f4', {
        type: 'number',
        scale: { max: 5, step: 0.5 },
      }),
    );
  });

  /*
     MAK-80: scores out of 10 turned into five stars and every 6 and up was cleared. The
     picker now asks the server for the scale the values fit, and says so even when nothing
     is lost: the scale was chosen for the person, so they are told which one it is.
  */
  it('fits a new rating to the numbers it holds, and explains before writing', async () => {
    const plain: FieldDef = { ...rating, scale: null };
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 8, incompatible: 0, scale: { max: 10, step: 1 } });
    vi.mocked(api.updateNotebookField).mockResolvedValue({
      field: { ...plain, scale: { max: 10, step: 1 } },
      cleared: 0,
    });
    mount([plain]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Type of Stars'), { target: { value: 'rating' } });

    await screen.findByText((_, node) => node?.textContent === 'Change Stars to a rating out of 10?');
    expect(api.previewFieldConversion).toHaveBeenCalledWith('nb1', 'f4', 'number', 'fit', undefined);
    expect(screen.getByText('8 notes have a value. Every one fits a rating out of 10, so each keeps its number.')).toBeTruthy();
    expect(api.updateNotebookField).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Change to rating'));
    await waitFor(() =>
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f4', {
        type: 'number',
        scale: { max: 10, step: 1 },
      }),
    );
  });

  it('makes a rating at once when the number holds no values', async () => {
    const plain: FieldDef = { ...rating, scale: null };
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 0, incompatible: 0, scale: { max: 5, step: 0.5 } });
    vi.mocked(api.updateNotebookField).mockResolvedValue({ field: { ...plain, scale: { max: 5, step: 0.5 } }, cleared: 0 });
    mount([plain]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Type of Stars'), { target: { value: 'rating' } });
    await waitFor(() =>
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f4', {
        type: 'number',
        scale: { max: 5, step: 0.5 },
      }),
    );
    expect(screen.queryByLabelText('Confirm change field type')).toBeNull();
  });

  /*
     Both halves of the scale can differ from what the server holds at once. The question
     then has to name the halves as well as the max: they are exactly what gets cleared,
     and "out of 5" alone reads as though they survive.
  */
  it('names the lost half steps as well as the new max when both change', async () => {
    const halfStepTen: FieldDef = { ...rating, scale: { max: 10, step: 0.5 } };
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 5, incompatible: 3, scale: { max: 5, step: 1 } });
    mount([halfStepTen]);
    await screen.findByText('Stars');

    // A rating drawn out of 10 with halves, moving to 5 without them.
    fireEvent.change(screen.getByLabelText('Rating scale maximum'), { target: { value: '5' } });
    await screen.findByText((_, node) => node?.textContent === 'Change Stars to out of 5?');
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() =>
      expect(screen.queryByText((_, node) => node?.textContent === 'Change Stars to out of 5?')).toBeNull(),
    );

    fireEvent.click(screen.getByRole('checkbox'));
    expect(
      await screen.findByText((_, node) => node?.textContent === 'Drop half steps on Stars?'),
    ).toBeTruthy();
    expect(api.updateNotebookField).not.toHaveBeenCalled();
  });

  /*
     If the preview cannot be fetched, the count is unknown, and writing anyway is the
     original bug, clearing values without ever naming them. The error surfaces instead.
  */
  it('does not write a narrower scale when the preview fails', async () => {
    vi.mocked(api.previewFieldConversion).mockRejectedValue(new Error('Network down'));
    mount([rating]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Rating scale maximum'), { target: { value: '5' } });

    expect(await screen.findByText('Network down')).toBeTruthy();
    expect(api.updateNotebookField).not.toHaveBeenCalled();
  });

  it('writes a wider scale without asking, because nothing can be cleared', async () => {
    const five: FieldDef = { ...rating, scale: { max: 5, step: 1 } };
    vi.mocked(api.previewFieldConversion).mockResolvedValue({ values: 3, incompatible: 0, scale: { max: 10, step: 1 } });
    vi.mocked(api.updateNotebookField).mockResolvedValue({
      field: { ...five, scale: { max: 10, step: 1 } },
      cleared: 0,
    });
    mount([five]);
    await screen.findByText('Stars');
    fireEvent.change(screen.getByLabelText('Rating scale maximum'), { target: { value: '10' } });
    await waitFor(() =>
      expect(api.updateNotebookField).toHaveBeenCalledWith('nb1', 'f4', { scale: { max: 10, step: 1 } }),
    );
    expect(screen.queryByLabelText('Confirm change rating scale')).toBeNull();
  });
});

describe('NotebookEditor views', () => {
  const VIEWS: NotebookView[] = [
    { id: 'v1', notebookId: 'nb1', name: 'Business 2026', position: 0, query: { tag: ['Acme'] }, updatedAt: 1 },
    { id: 'v2', notebookId: 'nb1', name: 'Personal', position: 1, query: { tag: ['Home'] }, updatedAt: 1 },
    { id: 'v3', notebookId: 'nb2', name: 'Elsewhere', position: 0, query: {}, updatedAt: 1 },
  ];
  beforeAll(() => {
    vi.stubGlobal('scrollTo', () => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("lists the notebook's own views, in order, between the fields and the rest", async () => {
    mount(fields, null, VIEWS);
    const section = (await screen.findByRole('heading', { name: 'Views' })).closest('section')!;
    const names = [...section.querySelectorAll('.view-admin-name')].map((e) => e.textContent);
    expect(names).toEqual(['Business 2026', 'Personal']);
  });

  it('says where views come from when there are none, with the way there', async () => {
    mount(fields, null, []);
    const link = await screen.findByRole('link', { name: "the notebook's list" });
    expect(link.closest('li')?.textContent).toBe("No views yet. Save one from the notebook's list.");
    expect(link.getAttribute('href')).toContain('/notes?notebook=');
  });

  it('moves a view one place, and holds the order until the library has it', async () => {
    const update = vi.spyOn(actions, 'updateView').mockResolvedValue({ ...VIEWS[1]!, position: 0 });
    mount(fields, null, VIEWS);
    expect((await screen.findByRole('button', { name: 'Move Business 2026 up' })).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Move Personal down' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Move Personal up' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('v2', { position: 0 }));
    const section = screen.getByRole('heading', { name: 'Views' }).closest('section')!;
    expect([...section.querySelectorAll('.view-admin-name')].map((e) => e.textContent)).toEqual(['Personal', 'Business 2026']);
  });

  it('deletes a view after a confirm that names it', async () => {
    const remove = vi.spyOn(actions, 'deleteView').mockResolvedValue(undefined);
    mount(fields, null, VIEWS);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Personal' }));
    const confirm = await screen.findByRole('group', { name: 'Confirm delete view' });
    expect(confirm.textContent).toContain('Delete the view “Personal”?');
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete view' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('v2'));
  });

  it('renames a view in its row', async () => {
    const update = vi.spyOn(actions, 'updateView').mockResolvedValue({ ...VIEWS[0]!, name: 'Business 2027' });
    mount(fields, null, VIEWS);
    fireEvent.click(await screen.findByText('Business 2026'));
    const field = await screen.findByRole('textbox', { name: 'New name for Business 2026' });
    fireEvent.change(field, { target: { value: 'Business 2027' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('v1', { name: 'Business 2027' }));
  });

  /* The field took the name button's place; closing it gives focus back to that row. */
  it('gives focus back to the view\'s name when its rename is cancelled', async () => {
    mount(fields, null, VIEWS);
    fireEvent.click(await screen.findByText('Personal'));
    await screen.findByRole('textbox', { name: 'New name for Personal' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Personal'));
    expect(document.activeElement?.tagName).toBe('BUTTON');
  });
});
