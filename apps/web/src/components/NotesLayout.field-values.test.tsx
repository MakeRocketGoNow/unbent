import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, createMemoryHistory, Outlet, RouterProvider } from '@tanstack/react-router';
import type { FeedNote, FieldDef } from '@unbent/shared';
import * as api from '../notes-api.js';
import { installTestLibrary, type TestLibrary } from '../store/test-library.js';
import { installLibraryQueries } from '../queries.js';
import { NotesLayout } from './NotesLayout.js';
import { filters } from '../routes/notes.js';

/**
 * The values a text field's filter offers, from the list's side: read only once the
 * sheet's Fields page is open, since the read is a pass over every note of the notebook,
 * and read from the whole notebook rather than the list as filtered, so a value does not
 * leave the choices when a tag is picked. Against the real layout and the in-memory
 * library; `FieldsPicker.test.tsx` holds how the choices are drawn.
 */

vi.mock('../useAppSession.js', () => ({
  useAppSession: () => ({ session: { user: { id: 'u1', email: 'someone@example.com' } }, isPending: false, unreachable: false }),
}));
vi.mock('../notes-api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../notes-api.js')>()),
  getConfig: vi.fn(),
  searchNotes: vi.fn(),
}));
vi.mock('../index-files.js', () => ({ indexUploadedFile: vi.fn(), useIndexing: () => ({ queued: 0, running: false, failed: 0 }) }));

const NB = 'aaaaaaaa-0000-4000-8000-000000000001';
const NB2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const WHO = 'bbbbbbbb-0000-4000-8000-000000000001';
const WHO2 = 'bbbbbbbb-0000-4000-8000-000000000002';

const merchant = (id: string, notebookId: string): FieldDef => ({
  id,
  notebookId,
  name: 'Merchant',
  type: 'text',
  options: [],
  scale: null,
  currency: null,
  position: 0,
});

const note = (id: string, notebookId: string, fieldId: string, value: string, over: Partial<FeedNote> = {}): FeedNote => ({
  id,
  title: id,
  body: '',
  createdAt: 1,
  updatedAt: 1,
  tagIds: [],
  notebookId,
  files: [],
  fields: [{ fieldId, name: 'Merchant', type: 'text', value, notebookId, notebook: 'x' }],
  ...over,
});

let lib: TestLibrary | null = null;
let stopLibraryQueries: (() => void) | null = null;

function mount(initial: string) {
  lib = installTestLibrary({
    notes: [
      note('a', NB, WHO, 'Globex', { tagIds: ['t1'] }),
      note('b', NB, WHO, 'Acme'),
      // Trashed, and in another notebook: neither is the notebook's to offer.
      note('c', NB, WHO, 'Umbrella', { deletedAt: 5 }),
      note('d', NB2, WHO2, 'Initech'),
    ],
    notebooks: [
      { id: NB, name: 'Receipts', purpose: null, emoji: null, fieldDefs: [merchant(WHO, NB)] },
      { id: NB2, name: 'Projects', purpose: null, emoji: null, fieldDefs: [merchant(WHO2, NB2)] },
    ],
    tags: [{ id: 't1', name: 'Travel', color: null }],
  });
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const notesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notes',
    validateSearch: filters,
    component: () => (
      <NotesLayout>
        <Outlet />
      </NotesLayout>
    ),
  });
  const indexRoute = createRoute({ getParentRoute: () => notesRoute, path: '/', component: () => <p>nothing open</p> });
  const router = createRouter({
    routeTree: rootRoute.addChildren([notesRoute.addChildren([indexRoute])]),
    history: createMemoryHistory({ initialEntries: [initial] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  stopLibraryQueries = installLibraryQueries(client);
  render(
    <QueryClientProvider client={client}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
  /** Whether the values have been read at all: a query that never ran has no update. */
  const read = () =>
    client
      .getQueryCache()
      .findAll({ queryKey: ['notes', 'field-values'] })
      .some((q) => q.state.dataUpdatedAt > 0);
  return { read };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.mocked(api.getConfig).mockResolvedValue({ providers: [] } as unknown as Awaited<ReturnType<typeof api.getConfig>>);
  vi.mocked(api.searchNotes).mockResolvedValue([]);
  // jsdom has no `showModal`; stubbed as in `Sheet.test.tsx`.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  stopLibraryQueries?.();
  stopLibraryQueries = null;
  lib?.uninstall();
  lib = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("a text field's values on the Fields page", () => {
  it('are read only once the page is open, from the whole notebook, not the filtered list', async () => {
    // Filtered to the Travel tag, which only Globex's note carries.
    const { read } = mount('/notes?notebook=Receipts&tag=%5B%22Travel%22%5D&view=list');
    await screen.findByRole('heading', { name: 'Receipts' });
    fireEvent.click(await screen.findByRole('button', { name: /^Filter notes/ }));
    const fieldsRow = await screen.findByRole('button', { name: /^Fields/ });
    // The sheet is open on its first page: the list has never needed the values.
    expect(read()).toBe(false);
    fireEvent.click(fieldsRow);
    const who = await screen.findByRole('combobox', { name: 'Merchant' });
    await waitFor(() =>
      expect([...who.querySelectorAll('optgroup option')].map((o) => o.textContent)).toEqual(['Acme', 'Globex']),
    );
    expect(read()).toBe(true);
  });
});
