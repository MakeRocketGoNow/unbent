import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import type { Note } from '@unbent/shared';
import * as api from '../notes-api.js';
import { NoteChangedError } from '../notes-api.js';
import { installTestLibrary } from '../store/test-library.js';
import type { Outbox } from '../store/actions.js';
import { installLibraryQueries, keys } from '../queries.js';
import { seedFrom, type NoteDraft } from '../note-patch.js';
import { Workspace } from './Workspace.js';

vi.mock('../notes-api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../notes-api.js')>()),
  updateNote: vi.fn(),
}));
const { AUTOSAVE_MS, PAST_AUTOSAVE_MS } = vi.hoisted(() => ({ AUTOSAVE_MS: 150, PAST_AUTOSAVE_MS: 400 }));

// The autosave's real delay is 800 ms, and every save below pays it in full: the hook
// is what Workspace renders, so there is no other way through. The behaviour under test
// is the ordering of saves and answers, not the length of the pause, so the delay is
// shortened here: long enough that an answer arranged to land "inside the delay" still
// does on a loaded CI runner, and short enough that the file no longer takes most of
// its time waiting. The sleeps that wait "past the delay" below are sized against it.
vi.mock('../useAutosave.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../useAutosave.js')>();
  return {
    ...mod,
    useAutosave: ((value, save, opts) => mod.useAutosave(value, save, { delay: AUTOSAVE_MS, ...opts })) as typeof mod.useAutosave,
  };
});

vi.mock('../store/use-outbox.js', () => ({
  useOutbox: vi.fn(),
  useSyncStatus: vi.fn(),
}));
import { useOutbox, useSyncStatus } from '../store/use-outbox.js';

/**
 * A save's answer can carry a change made elsewhere that did not move the note's date
 * (a notebook renamed, a tag merged in), and it becomes the next save's base. The draft
 * being typed must take what the person has not edited from it, or the next save sends
 * the stale value back. Both ways an answer arrives: from the outbox, and from a save
 * the server answered itself.
 */
const server: Note = {
  id: 'n1',
  title: 'Trip notes',
  body: 'Body',
  tags: [],
  notebook: null,
  createdAt: 0,
  updatedAt: 100,
  fields: [],
};
const elsewhere = { tags: ['receipts'], notebook: 'Coupons' };

type Ack = (id: string, updated: Note, sent: NoteDraft) => void;

function outbox(onAck: (l: Ack) => void) {
  const status = () => ({ pending: 0, durable: true, waiting: new Set(), conflicts: new Map(), uploadNotices: new Map(), storeFull: null });
  return {
    status,
    subscribe: (l: (s: ReturnType<typeof status>) => void) => {
      l(status());
      return () => {};
    },
    onAcknowledged: (l: Ack) => {
      onAck(l);
      return () => {};
    },
    resolveConflict: vi.fn(),
    dispose: async () => {},
    executor: {},
  } as unknown as Outbox;
}

/**
 * The workspace on a note. A filed one is mounted with no notebooks query seeded: its
 * notebook and fields come from the library the test installed.
 */
function mount(note: Note = server) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(keys.attachments(note.id), []);
  client.setQueryData(keys.tags(), []);
  client.setQueryData(keys.config(), { providers: [], autofill: false });
  if (note.notebook === null) client.setQueryData(keys.notebooks(), { notebooks: [], unfiled: 1 });
  const rootRoute = createRootRoute({ component: () => <Workspace noteId={note.id} /> });
  const notesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/notes' });
  const router = createRouter({
    routeTree: rootRoute.addChildren([notesRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider client={client}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
  return client;
}

const title = () => screen.findByPlaceholderText<HTMLInputElement>('Untitled');
const type = async (value: string) => {
  const input = await title();
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
};

let lib: ReturnType<typeof installTestLibrary>;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.mocked(useSyncStatus).mockReturnValue({ pending: 0, durable: true, waiting: new Set(), conflicts: new Map(), uploadNotices: new Map(), storeFull: null });
  const { tags: _t, notebook: _n, ...row } = server;
  lib = installTestLibrary({ notes: [{ ...row, tagIds: [], files: [] }] });
});

afterEach(() => {
  lib.uninstall();
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a save answered while typing', () => {
  it('takes what the server changed elsewhere, so the next save does not send it back', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote)
      .mockResolvedValueOnce({ ...server, ...elsewhere, title: 'Trip notes, one', updatedAt: 101 })
      .mockResolvedValueOnce({ ...server, ...elsewhere, title: 'Trip notes, two', updatedAt: 102 });
    mount();

    await type('Trip notes, one');
    await waitFor(() => expect(api.updateNote).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await type('Trip notes, two');
    await waitFor(() => expect(api.updateNote).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(vi.mocked(api.updateNote).mock.calls[1]).toEqual([server.id, { title: 'Trip notes, two', ifUpdatedAt: 101 }]);
  });

  it('stays Saved when the answer to a save with nothing typed since changed something elsewhere', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote).mockResolvedValueOnce({ ...server, ...elsewhere, title: 'Trip notes, one', updatedAt: 101 });
    mount();

    await type('Trip notes, one');
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy(), { timeout: 3000 });
    // Past the autosave's delay: a rebase read as an edit would have cleared the label.
    await act(() => new Promise((r) => setTimeout(r, PAST_AUTOSAVE_MS)));
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(api.updateNote).toHaveBeenCalledTimes(1);
  });

  it('does not send the old tags with a keystroke typed and taken back while the save was out', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    let answer: (n: Note) => void = () => {};
    vi.mocked(api.updateNote)
      .mockImplementationOnce(() => new Promise<Note>((r) => (answer = r)))
      .mockImplementation(async (_id, patch) => ({ ...server, ...elsewhere, ...patch, updatedAt: 102 }) as Note);
    mount();

    await type('Trip notes, one');
    await waitFor(() => expect(api.updateNote).toHaveBeenCalledTimes(1), { timeout: 3000 });
    // Equal to what was sent again, but a new draft the autosave is now holding.
    await type('Trip notes, one!');
    await type('Trip notes, one');
    await act(async () => answer({ ...server, ...elsewhere, title: 'Trip notes, one', updatedAt: 101 }));
    await act(() => new Promise((r) => setTimeout(r, PAST_AUTOSAVE_MS)));
    for (const [, patch] of vi.mocked(api.updateNote).mock.calls.slice(1)) {
      expect(patch).not.toHaveProperty('tags');
      expect(patch).not.toHaveProperty('notebook');
    }
  });

  it('takes the same from an acknowledgement that lands mid-typing, and keeps the typing', async () => {
    let ack: Ack = () => {};
    vi.mocked(useOutbox).mockReturnValue(outbox((l) => (ack = l)));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...server, ...elsewhere, ...patch, updatedAt: 102 }) as Note);
    mount();

    // Still inside the autosave's delay, so the draft is dirty when the answer comes.
    await type('Trip notes, typed');
    const sent = seedFrom(server);
    await act(async () => ack(server.id, { ...server, ...elsewhere, updatedAt: 101 }, sent));
    expect((await title()).value).toBe('Trip notes, typed');

    await waitFor(() => expect(api.updateNote).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(vi.mocked(api.updateNote).mock.calls[0]).toEqual([server.id, { title: 'Trip notes, typed', ifUpdatedAt: 101 }]);
  });
});

/**
 * A number at "12." is left out of the patch so the title typed beside it still saves.
 * The answer then does not have those digits, and a reseed from it used to put the
 * stored value back while the person was still looking at Unsaved.
 */
describe('a save that left a half-typed field out of the patch', () => {
  const amountId = '11111111-1111-1111-1111-111111111111';
  const receipt: Note = {
    ...server,
    notebook: 'Receipts',
    fields: [
      {
        fieldId: amountId,
        name: 'Amount',
        type: 'number',
        value: 10,
        notebookId: 'nb-receipts',
        notebook: 'Receipts',
      },
    ],
  };

  beforeEach(() => {
    lib.uninstall();
    const { tags: _t, notebook: _n, ...row } = receipt;
    lib = installTestLibrary({
      notes: [{ ...row, notebookId: 'nb-receipts', tagIds: [], files: [] }],
      notebooks: [
        {
          id: 'nb-receipts',
          name: 'Receipts',
          purpose: null,
          emoji: null,
          fieldDefs: [
            {
              id: amountId,
              notebookId: 'nb-receipts',
              name: 'Amount',
              type: 'number',
              options: [],
              scale: null,
              currency: null,
              position: 0,
            },
          ],
        },
      ],
    });
  });

  it('keeps the half-typed value after the title save comes back', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...receipt, ...patch, updatedAt: 101 }) as Note);
    mount(receipt);

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    await waitFor(() => expect(api.updateNote).toHaveBeenCalled(), { timeout: 3000 });
    expect(vi.mocked(api.updateNote).mock.calls.some(([, patch]) => 'fields' in (patch as object))).toBe(false);
    await waitFor(() => expect(screen.getByText('Unsaved')).toBeTruthy());
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('12.');
  });

  /*
     The outbox's subscription holds the render it was made in. A note with no Amount yet
     has no stored row to say the field is a number, so only the notebook's definitions
     can, and the acknowledgement must read them as they are now, not as they were then.
  */
  it('keeps a first value in a field the note had none for when the outbox acknowledges', async () => {
    lib.uninstall();
    const { tags: _t, notebook: _n, ...row } = { ...receipt, fields: [] };
    lib = installTestLibrary({
      notes: [{ ...row, notebookId: 'nb-receipts', tagIds: [], files: [] }],
      notebooks: [
        {
          id: 'nb-receipts',
          name: 'Receipts',
          purpose: null,
          emoji: null,
          fieldDefs: [
            {
              id: amountId,
              notebookId: 'nb-receipts',
              name: 'Amount',
              type: 'number',
              options: [],
              scale: null,
              currency: null,
              position: 0,
            },
          ],
        },
      ],
    });
    let ack: Ack = () => {};
    vi.mocked(useOutbox).mockReturnValue(outbox((l) => (ack = l)));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...receipt, fields: [], ...patch, updatedAt: 102 }) as Note);
    mount(receipt);

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    // The save carried the draft whole; "12." was in it and left out of the patch.
    const sent = { ...seedFrom({ ...receipt, fields: [] }), title: 'Trip notes, lunch', fields: { [amountId]: '12.' } };
    await act(async () => ack(receipt.id, { ...receipt, fields: [], title: 'Trip notes, lunch', updatedAt: 101 }, sent));
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('12.');
  });

  it('keeps the half-typed value when the feed brings another device’s copy', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...receipt, ...patch, updatedAt: 101 }) as Note);
    const stop = installLibraryQueries(mount(receipt));

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    await waitFor(() => expect(api.updateNote).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText('Unsaved')).toBeTruthy());
    // Another device renamed the note; its copy has the stored 10, not the digits here.
    const { tags: _t, notebook: _n, ...row } = { ...receipt, title: 'Lunch, renamed', updatedAt: 200 };
    await act(async () => lib.upsert('note', { ...row, notebookId: 'nb-receipts', tagIds: [], files: [] }));
    await waitFor(async () => expect((await title()).value).toBe('Lunch, renamed'));
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('12.');
    stop();
  });

  it('keeps the half-typed value through Keep mine', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    // Another device renamed the note first; the first save is refused, Keep mine goes on top.
    const theirs: Note = { ...receipt, title: 'Lunch, renamed', updatedAt: 200 };
    vi.mocked(api.updateNote)
      .mockRejectedValueOnce(new NoteChangedError(theirs))
      .mockImplementation(async (_id, patch) => ({ ...theirs, ...patch, updatedAt: 201 }) as Note);
    mount(receipt);

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    await screen.findByRole('alert', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    });
    await waitFor(() => expect(api.updateNote).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect((await title()).value).toBe('Trip notes, lunch');
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('12.');
  });

  /*
     Held is for a value the person can still finish. Once the notebook no longer defines
     the field (deleted in another tab, or the note filed elsewhere) the editor does not
     draw it, and holding it would leave the head on Unsaved over nothing on screen.
  */
  it('lets go of a half-typed value whose field the notebook no longer has', async () => {
    lib.uninstall();
    const { tags: _t, notebook: _n, ...row } = { ...receipt, fields: [] };
    const notebook = {
      id: 'nb-receipts',
      name: 'Receipts',
      purpose: null,
      emoji: null,
      fieldDefs: [
        {
          id: amountId,
          notebookId: 'nb-receipts',
          name: 'Amount',
          type: 'number' as const,
          options: [],
          scale: null,
          currency: null,
          position: 0,
        },
      ],
    };
    lib = installTestLibrary({ notes: [{ ...row, notebookId: 'nb-receipts', tagIds: [], files: [] }], notebooks: [notebook] });
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...receipt, fields: [], ...patch, updatedAt: 101 }) as Note);
    const stop = installLibraryQueries(mount(receipt));

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    await act(async () => lib.upsert('notebook', { ...notebook, fieldDefs: [] }));
    await waitFor(() => expect(screen.queryByLabelText('Amount')).toBeNull());
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy(), { timeout: 3000 });
    stop();
  });

  /*
     The same, with a value stored: what filing the note elsewhere leaves. The editor
     draws the stored 10 as a read-only row from the old notebook, so "12." has nowhere to
     be finished, though the stored row still says the field is a number.
  */
  it('lets go of a half-typed value whose field is only carried from another notebook', async () => {
    vi.mocked(useOutbox).mockReturnValue(outbox(() => {}));
    vi.mocked(api.updateNote).mockImplementation(async (_id, patch) => ({ ...receipt, ...patch, updatedAt: 101 }) as Note);
    const stop = installLibraryQueries(mount(receipt));

    await type('Trip notes, lunch');
    const amount = await screen.findByLabelText<HTMLInputElement>('Amount');
    await act(async () => {
      fireEvent.change(amount, { target: { value: '12.' } });
    });
    const notebook = lib.notebooks.get('nb-receipts')!;
    await act(async () => lib.upsert('notebook', { ...notebook, fieldDefs: [] }));
    await waitFor(() => expect(screen.queryByLabelText('Amount')).toBeNull());
    expect(screen.getByText('from Receipts')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy(), { timeout: 3000 });
    stop();
  });
});

/*
   A field is stored without the spaces around it, and the save goes out in the pause
   after a word. The answer must not take that space from under the caret, by either
   road: the server's own answer to the save, or the outbox's acknowledgement after it.
   The field keeps the typed text to itself and gives the draft the trimmed value
   (`NoteFields.tsx`), so the save carries no space for an answer to disagree with.
*/
describe('a save that came back with a field trimmed', () => {
  const merchantId = '22222222-2222-2222-2222-222222222222';
  const merchant = (value: string) => ({
    fieldId: merchantId,
    name: 'Merchant',
    type: 'text' as const,
    value,
    notebookId: 'nb-receipts',
    notebook: 'Receipts',
  });
  const receipt: Note = { ...server, notebook: 'Receipts', fields: [merchant('Acme')] };

  beforeEach(() => {
    lib.uninstall();
    const { tags: _t, notebook: _n, ...row } = receipt;
    lib = installTestLibrary({
      notes: [{ ...row, notebookId: 'nb-receipts', tagIds: [], files: [] }],
      notebooks: [
        {
          id: 'nb-receipts',
          name: 'Receipts',
          purpose: null,
          emoji: null,
          fieldDefs: [
            { id: merchantId, notebookId: 'nb-receipts', name: 'Merchant', type: 'text', options: [], scale: null, currency: null, position: 0 },
          ],
        },
      ],
    });
  });

  it('keeps the space typed after a word, so the next word does not join it', async () => {
    let ack: Ack = () => {};
    vi.mocked(useOutbox).mockReturnValue(outbox((l) => (ack = l)));
    // The server, storing the value as it does: trimmed.
    const saved: Note = { ...receipt, fields: [merchant('Acme Hardware')], updatedAt: 101 };
    vi.mocked(api.updateNote).mockResolvedValue(saved);
    mount(receipt);

    const field = await screen.findByLabelText<HTMLInputElement>('Merchant');
    await act(async () => {
      fireEvent.change(field, { target: { value: 'Acme Hardware ' } });
    });
    await waitFor(() => expect(api.updateNote).toHaveBeenCalled(), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(screen.getByLabelText<HTMLInputElement>('Merchant').value).toBe('Acme Hardware ');

    expect(vi.mocked(api.updateNote).mock.calls[0]?.[1]).toMatchObject({ fields: { [merchantId]: 'Acme Hardware' } });

    const sent = { ...seedFrom(receipt), fields: { [merchantId]: 'Acme Hardware' } };
    await act(async () => ack(receipt.id, saved, sent));
    expect(screen.getByLabelText<HTMLInputElement>('Merchant').value).toBe('Acme Hardware ');
    expect(screen.getByText('Saved')).toBeTruthy();
  });
});
