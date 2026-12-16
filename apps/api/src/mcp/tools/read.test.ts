import { describe, expect, it } from 'vitest';
import type { FieldDef } from '@unbent/shared';
import { appLinks } from '../../lib/app-links.js';
import { registerReadTools } from './read.js';
import type { NotesRepo } from '../../lib/notes-repo.js';

/*
 * The read tools are thin over the repo; what is worth pinning is the part that is not:
 * turning the names a model sends into the ids and filters the store takes.
 */

type Handler = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}>;

/** A self-hosted instance's address, so a link that ignored it would show. */
const APP_URL = 'https://notes.example.com';

function collect(notes: NotesRepo, attachments: unknown = {}): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  const server = {
    registerTool(name: string, _config: unknown, handler: Handler) {
      tools.set(name, handler);
      return {} as never;
    },
  };
  registerReadTools(server as never, notes, attachments as never, appLinks(APP_URL), { vision: true });
  return tools;
}

const answer = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);

describe('list_notes with field filters', () => {
  const def = (id: string, name: string, type: FieldDef['type']): FieldDef => ({
    id,
    notebookId: 'nb-1',
    name,
    type,
    options: [],
    scale: null,
    currency: null,
    position: 0,
  });
  const fields = [def('f-expires', 'Expires', 'date'), def('f-store', 'Store', 'text')];

  function listRepo() {
    const pages: Array<{ list: Record<string, unknown>; count: Record<string, unknown> | null }> = [];
    const repo = {
      notebookByName: async (name: string) =>
        name.toLowerCase() === 'coupons' ? { id: 'nb-1', name: 'Coupons', fields } : null,
      listPage: async (list: Record<string, unknown>, count: Record<string, unknown> | null) => {
        pages.push({ list, count });
        return { items: [], total: 0 };
      },
    } as unknown as NotesRepo;
    return { pages, list: collect(repo).get('list_notes')! };
  }

  it('resolves names to ids, case-insensitively, for the page and for the count', async () => {
    const { pages, list } = listRepo();

    const result = await list({
      limit: 25,
      notebook: 'coupons',
      fields: [
        { field: 'expires', op: 'lte', value: '2026-12-31' },
        { field: 'STORE', op: 'empty' },
      ],
    });

    expect(result.isError).toBeFalsy();
    const expected = [
      { fieldId: 'f-expires', op: 'lte', value: '2026-12-31' },
      { fieldId: 'f-store', op: 'empty' },
    ];
    expect(pages[0]?.list['fields']).toEqual(expected);
    // The total has to see the same filter as the page, or the header contradicts the rows.
    expect(pages[0]?.count?.['fields']).toEqual(expected);
  });

  it('refuses an unknown field name and lists the notebook\'s real ones', async () => {
    const { pages, list } = listRepo();
    const result = await list({ limit: 25, notebook: 'Coupons', fields: [{ field: 'Vendor', op: 'set' }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('"Vendor"');
    expect(result.content[0]!.text).toContain('Expires, Store');
    expect(pages).toHaveLength(0);
  });

  it('needs a notebook, since a field name means nothing outside one', async () => {
    const { list } = listRepo();
    for (const notebook of [undefined, '[unfiled]']) {
      const result = await list({ limit: 25, notebook, fields: [{ field: 'Expires', op: 'set' }] });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('need a notebook');
    }
    const missing = await list({ limit: 25, notebook: 'Nope', fields: [{ field: 'Expires', op: 'set' }] });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain('No such notebook: Nope');
  });

  it('refuses a value the op cannot use, by the same rule the URL filter applies', async () => {
    const { pages, list } = listRepo();
    const bad = [
      { field: 'Expires', op: 'lte', value: 'next week' },
      { field: 'Store', op: 'eq' },
      { field: 'Store', op: 'set', value: 'Acme' },
    ];
    for (const f of bad) {
      const result = await list({ limit: 25, notebook: 'Coupons', fields: [f] });
      expect(result.isError, JSON.stringify(f)).toBe(true);
    }
    expect(pages).toHaveLength(0);
  });

  it('leaves the filters out entirely when none are given', async () => {
    const { pages, list } = listRepo();
    answer(await list({ limit: 25, notebook: 'Coupons' }));
    expect(pages[0]?.list['fields']).toBeUndefined();
  });
});

describe('list_notes compact with include (MAK-216)', () => {
  const def = (id: string, name: string): FieldDef => ({
    id,
    notebookId: 'nb-1',
    name,
    type: 'text',
    options: [],
    scale: null,
    currency: null,
    position: 0,
  });
  const fields = [def('f-type', 'Type'), def('f-url', 'URL'), def('f-year', 'Year')];
  const value = (fieldId: string, name: string, v: string, notebookId = 'nb-1') => ({
    fieldId,
    name,
    type: 'text',
    value: v,
    notebookId,
    notebook: notebookId === 'nb-1' ? 'Acme Screenings' : 'Elsewhere',
    position: 0,
  });

  function listRepo() {
    const pages: Array<Record<string, unknown>> = [];
    let lookups = 0;
    const repo = {
      notebookByName: async (name: string) => {
        lookups++;
        return name.toLowerCase() === 'acme screenings' ? { id: 'nb-1', name: 'Acme Screenings', fields } : null;
      },
      listPage: async (list: Record<string, unknown>) => {
        pages.push(list);
        return {
          items: [
            {
              id: 'n1',
              title: 'Coyote Returns',
              notebook: 'Acme Screenings',
              notebookId: 'nb-1',
              tags: [],
              // A leftover "Type" from another notebook must not stand in for this one's.
              fields: [value('f-other', 'Type', 'Wrong'), value('f-type', 'Type', 'Movie'), value('f-year', 'Year', '1999')],
            },
            { id: 'n2', title: 'Acme: The Series', notebook: 'Acme Screenings', notebookId: 'nb-1', tags: ['tv'] },
          ],
          total: 2,
        };
      },
    } as unknown as NotesRepo;
    return { pages, lookups: () => lookups, list: collect(repo).get('list_notes')! };
  }

  it('adds just the named fields to each row, by their stored names, null where unset', async () => {
    const { pages, list } = listRepo();
    const page = answer(await list({ limit: 500, compact: true, notebook: 'acme screenings', include: ['type', 'URL'] }));
    expect(pages[0]?.['compactFields']).toEqual(['f-type', 'f-url']);
    expect(page.notes).toEqual([
      { id: 'n1', title: 'Coyote Returns', notebook: 'Acme Screenings', tags: [], fields: { Type: 'Movie', URL: null } },
      { id: 'n2', title: 'Acme: The Series', notebook: 'Acme Screenings', tags: ['tv'], fields: { Type: null, URL: null } },
    ]);
  });

  it('looks the notebook up once when include and a field filter both need it', async () => {
    const { lookups, list } = listRepo();
    const result = await list({
      limit: 25,
      compact: true,
      notebook: 'Acme Screenings',
      include: ['Year'],
      fields: [{ field: 'Type', op: 'set' }],
    });
    expect(result.isError).toBeFalsy();
    expect(lookups()).toBe(1);
  });

  it('asks for no field values when include is not given', async () => {
    const { pages, list } = listRepo();
    const page = answer(await list({ limit: 25, compact: true, notebook: 'Acme Screenings' }));
    expect(pages[0]?.['compactFields']).toEqual([]);
    expect(page.notes[0]).not.toHaveProperty('fields');
  });

  it('refuses an unknown name, a missing notebook, and a full page', async () => {
    const { pages, list } = listRepo();
    const unknown = await list({ limit: 25, compact: true, notebook: 'Acme Screenings', include: ['Rating'] });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain('Type, URL, Year');
    const noNotebook = await list({ limit: 25, compact: true, include: ['Type'] });
    expect(noNotebook.content[0]!.text).toContain('include needs a notebook');
    const full = await list({ limit: 25, notebook: 'Acme Screenings', include: ['Type'] });
    expect(full.isError).toBe(true);
    expect(full.content[0]!.text).toContain('compact');
    expect(pages).toHaveLength(0);
  });
});

/*
 * The order itself is the store's, pinned where the SQL is (test/field-sort.test.ts and the
 * live MCP suite). What the tool adds is the name, and three places the definition has to
 * reach together: the page, the count and the cursor.
 */
describe('list_notes with sortField', () => {
  const def = (id: string, name: string, type: FieldDef['type']): FieldDef => ({
    id,
    notebookId: 'nb-1',
    name,
    type,
    options: [],
    scale: null,
    currency: null,
    position: 0,
  });
  const expires = def('f-expires', 'Expires', 'date');
  const fields = [expires, def('f-store', 'Store', 'text')];
  const held = (fieldId: string, name: string, type: string, value: string) => ({
    fieldId,
    name,
    type,
    value,
    notebookId: 'nb-1',
    notebook: 'Coupons',
    position: 0,
  });

  function listRepo() {
    const pages: Array<{ list: Record<string, unknown>; count: Record<string, unknown> | null }> = [];
    const repo = {
      notebookByName: async (name: string) =>
        name.toLowerCase() === 'coupons' ? { id: 'nb-1', name: 'Coupons', fields } : null,
      listPage: async (list: Record<string, unknown>, count: Record<string, unknown> | null) => {
        pages.push({ list, count });
        return {
          items: [
            {
              id: 'n1',
              title: 'Acme 10% off',
              notebook: 'Coupons',
              notebookId: 'nb-1',
              createdAt: 0,
              updatedAt: 0,
              tags: [],
              fields: [held('f-store', 'Store', 'text', 'Acme'), held('f-expires', 'Expires', 'date', '2026-12-31')],
            },
          ],
          total: 1,
        };
      },
    } as unknown as NotesRepo;
    return { pages, list: collect(repo).get('list_notes')! };
  }

  it('resolves the name without case and sorts the page and the count by the same definition', async () => {
    const { pages, list } = listRepo();
    const result = await list({ limit: 25, notebook: 'coupons', sortField: ' EXPIRES ', order: 'asc' });
    expect(result.isError).toBeFalsy();
    expect(pages[0]?.list['sortField']).toBe(expires);
    expect(pages[0]?.list['order']).toBe('asc');
    // The count reads its date range off the sort, so it has to be told of the field too.
    expect(pages[0]?.count?.['sortField']).toBe(expires);
  });

  it('pages on from the field value of the last row, not from its date', async () => {
    const { list } = listRepo();
    // A full page, so there is a cursor to read.
    const page = answer(await list({ limit: 1, notebook: 'Coupons', sortField: 'Expires' }));
    const [key, id] = Buffer.from(page.cursor, 'base64url').toString().split('\u001f');
    expect(Number(key)).toBe(Date.UTC(2026, 11, 31));
    expect(id).toBe('n1');
  });

  it('loads the sort field on a compact page without adding it to the rows', async () => {
    const { pages, list } = listRepo();
    const page = answer(
      await list({ limit: 1, compact: true, notebook: 'Coupons', include: ['Store'], sortField: 'Expires' }),
    );
    // Without the value the cursor would read "no value" and the next page would skip
    // every valued note not yet shown.
    expect(pages[0]?.list['compactFields']).toEqual(['f-store', 'f-expires']);
    expect(page.notes[0].fields).toEqual({ Store: 'Acme' });
    expect(Buffer.from(page.cursor, 'base64url').toString().split('\u001f')[0]).not.toBe('');
  });

  it('does not ask for the value twice when include already names the field', async () => {
    const { pages, list } = listRepo();
    await list({ limit: 25, compact: true, notebook: 'Coupons', include: ['Expires'], sortField: 'expires' });
    expect(pages[0]?.list['compactFields']).toEqual(['f-expires']);
  });

  it('refuses an unknown name, a missing notebook and the trash, and reads no page for any', async () => {
    const { pages, list } = listRepo();
    const unknown = await list({ limit: 25, notebook: 'Coupons', sortField: 'Priority' });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain('Its fields are: Expires, Store.');
    const noNotebook = await list({ limit: 25, sortField: 'Expires' });
    expect(noNotebook.content[0]!.text).toContain('sortField needs a notebook');
    const trashed = await list({ limit: 25, notebook: 'Coupons', sortField: 'Expires', trashed: true });
    expect(trashed.isError).toBe(true);
    expect(trashed.content[0]!.text).toContain('trashed');
    expect(pages).toHaveLength(0);
  });

  it('leaves the field out entirely when none is given', async () => {
    const { pages, list } = listRepo();
    await list({ limit: 25, notebook: 'Coupons' });
    expect(pages[0]?.list).not.toHaveProperty('sortField');
    expect(pages[0]?.count).not.toHaveProperty('sortField');
  });
});

describe('list_tags with a notebook or tags', () => {
  function tagsRepo() {
    const calls: Array<{ method: string; arg?: unknown }> = [];
    const repo = {
      listTags: async () => {
        calls.push({ method: 'listTags' });
        return [{ id: 't1', name: 'Acme', count: 9 }];
      },
      tagCounts: async (filter: unknown) => {
        calls.push({ method: 'tagCounts', arg: filter });
        return [{ id: 't2', name: 'Food', count: 2 }];
      },
    } as unknown as NotesRepo;
    return { calls, tool: collect(repo).get('list_tags')! };
  }

  it('keeps the stored per-tag counts, and the query behind them, when nothing narrows it', async () => {
    const { calls, tool } = tagsRepo();
    expect(answer(await tool({}))).toEqual({ tags: [{ id: 't1', name: 'Acme', count: 9 }] });
    // An empty list narrows nothing, so it must not turn into the walk of a set.
    await tool({ tag: [] });
    expect(calls.map((c) => c.method)).toEqual(['listTags', 'listTags']);
  });

  it('counts within the set when a notebook, tags or both are given', async () => {
    const { calls, tool } = tagsRepo();
    expect(answer(await tool({ notebook: 'Coupons' })).tags).toEqual([{ id: 't2', name: 'Food', count: 2 }]);
    await tool({ tag: ['Acme'] });
    await tool({ notebook: '[unfiled]', tag: ['Acme', 'Food'] });
    expect(calls).toEqual([
      { method: 'tagCounts', arg: { notebook: 'Coupons', tags: undefined } },
      { method: 'tagCounts', arg: { notebook: undefined, tags: ['Acme'] } },
      { method: 'tagCounts', arg: { notebook: '[unfiled]', tags: ['Acme', 'Food'] } },
    ]);
  });
});

describe('list_tags with a notebook that has no tags to show', () => {
  function emptyRepo() {
    const asked: string[] = [];
    const repo = {
      tagCounts: async () => [],
      notebookByName: async (name: string) => {
        asked.push(name);
        return name === 'Coupons' ? { id: 'nb-1', name: 'Coupons', fields: [] } : null;
      },
    } as unknown as NotesRepo;
    return { asked, tool: collect(repo).get('list_tags')! };
  }

  it('says a notebook does not exist rather than that its notes carry no tags', async () => {
    const { tool } = emptyRepo();
    const result = await tool({ notebook: 'Cupons' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe('No such notebook: Cupons');
  });

  it('answers an empty list for a real notebook, and for notes in none without asking', async () => {
    const { asked, tool } = emptyRepo();
    expect(answer(await tool({ notebook: 'Coupons' }))).toEqual({ tags: [] });
    expect(answer(await tool({ notebook: '[unfiled]' }))).toEqual({ tags: [] });
    expect(asked).toEqual(['Coupons']);
  });
});

describe('list_notes with untagged', () => {
  function pageRepo() {
    const pages: Array<{ list: Record<string, unknown>; count: Record<string, unknown> | null }> = [];
    const repo = {
      listPage: async (list: Record<string, unknown>, count: Record<string, unknown> | null) => {
        pages.push({ list, count });
        return { items: [], total: 0 };
      },
    } as unknown as NotesRepo;
    return { pages, list: collect(repo).get('list_notes')! };
  }

  it('narrows the page and the total alike', async () => {
    const { pages, list } = pageRepo();
    const result = await list({ limit: 25, untagged: true, notebook: 'Coupons' });
    expect(result.isError).toBeFalsy();
    expect(pages[0]?.list['untagged']).toBe(true);
    expect(pages[0]?.count?.['untagged']).toBe(true);
  });

  it('refuses the pair with tag, which could only ever match nothing', async () => {
    const { pages, list } = pageRepo();
    const result = await list({ limit: 25, untagged: true, tag: ['Acme'] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('cannot be combined with tag');
    expect(pages).toHaveLength(0);
  });

  it('asks for nothing extra when it is off', async () => {
    const { pages, list } = pageRepo();
    await list({ limit: 25, untagged: false, tag: ['Acme'] });
    expect(pages[0]?.list['untagged']).toBeFalsy();
  });
});

describe('list_notes pages', () => {
  const row = {
    id: 'n-1',
    title: 'Acme 10% off',
    createdAt: 1,
    updatedAt: 2,
    tags: ['Deals'],
    notebook: 'Coupons',
    notebookId: 'nb-1',
    excerpt: 'Ten percent off at example.com',
  };

  function pageRepo() {
    const pages: Array<{ list: Record<string, unknown>; count: Record<string, unknown> | null }> = [];
    const repo = {
      listPage: async (list: Record<string, unknown>, count: Record<string, unknown> | null) => {
        pages.push({ list, count });
        return { items: [row], total: count ? 1 : null };
      },
    } as unknown as NotesRepo;
    return { pages, list: collect(repo).get('list_notes')! };
  }

  it('counts on the first page and not on one asked for with a cursor', async () => {
    const { pages, list } = pageRepo();

    expect(answer(await list({ limit: 25, untagged: true })).total).toBe(1);
    expect(pages[0]?.count).not.toBeNull();

    const next = answer(await list({ limit: 25, untagged: true, cursor: 'abc' }));
    expect(pages[1]?.count).toBeNull();
    // Absent rather than null or 0: a walk that read `total: 0` would stop.
    expect('total' in next).toBe(false);
  });

  it('answers a compact page with what a batch write needs to be checked against, and no more', async () => {
    const { pages, list } = pageRepo();
    const result = answer(await list({ limit: 500, compact: true }));
    expect(pages[0]?.list['limit']).toBe(500);
    // The store is told, so it does not read five hundred bodies to throw them away.
    expect(pages[0]?.list['compact']).toBe(true);
    expect(result.notes).toEqual([{ id: 'n-1', title: 'Acme 10% off', notebook: 'Coupons', tags: ['Deals'] }]);
  });

  it('keeps a full page to a hundred', async () => {
    const { pages, list } = pageRepo();
    const result = await list({ limit: 101, compact: false });
    expect(result.isError).toBe(true);
    expect(pages).toHaveLength(0);
  });
});

/*
 * Every note a read tool returns carries the absolute address it opens at, on the
 * instance's own origin, so an assistant can give the person a link rather than an id.
 */
describe('links in what the read tools return', () => {
  const live = {
    id: 'n-1',
    title: 'Acme 10% off',
    createdAt: 1,
    updatedAt: 2,
    tags: [],
    notebook: 'Watch Later',
    notebookId: 'nb-1',
  };

  it('gives each note in a page its link, and a trashed one the trash\'s', async () => {
    const repo = {
      listPage: async () => ({ items: [live, { ...live, id: 'n-2', deletedAt: 3 }], total: 2 }),
    } as unknown as NotesRepo;
    const result = answer(await collect(repo).get('list_notes')!({ limit: 25 }));
    expect(result.notes.map((n: { url: string }) => n.url)).toEqual([
      `${APP_URL}/notes/n-1`,
      `${APP_URL}/trash/n-2`,
    ]);
  });

  it('gives get_note and each search result the note\'s link', async () => {
    const repo = {
      getWithFiles: async (id: string) => (id === live.id ? { note: { ...live, body: '' }, files: [] } : null),
      search: async () => [{ id: 'n-1', title: live.title, updatedAt: 2, snippet: 'Acme' }],
    } as unknown as NotesRepo;
    const tools = collect(repo);
    expect(answer(await tools.get('get_note')!({ noteId: 'n-1' })).url).toBe(`${APP_URL}/notes/n-1`);
    const found = answer(await tools.get('search_notes')!({ query: 'acme', limit: 20 }));
    expect(found.results[0].url).toBe(`${APP_URL}/notes/n-1`);
  });

  it('links each notebook to the note list filtered to it', async () => {
    const repo = {
      notebooksOverview: async () => ({
        notebooks: [{ id: 'nb-1', name: 'Watch Later', count: 1 }],
        unfiled: 0,
        fields: [],
      }),
    } as unknown as NotesRepo;
    const result = answer(await collect(repo).get('list_notebooks')!({}));
    expect(result.notebooks[0].url).toBe(`${APP_URL}/notes?notebook=Watch+Later`);
  });
});

describe('file summaries on get_note and list_notes (MAK-172)', () => {
  const note = { id: 'n-1', title: 'Receipt', createdAt: 1, updatedAt: 2, tags: [], notebook: 'Receipts', notebookId: 'nb-1' };
  const read = { filename: 'receipt.jpg', contentType: 'image/jpeg', read: 'vision', summary: 'Acme Diner receipt — Receipt: $17.27' };
  const waiting = { filename: 'scan.pdf', contentType: 'application/pdf', read: 'pending', summary: null };

  it('gives every file on get_note its status and summary, told whether there is a vision model', async () => {
    const asked: unknown[] = [];
    const repo = {
      getWithFiles: async (_id: string, opts: unknown) => {
        asked.push(opts);
        return { note: { ...note, body: '' }, files: [{ ...read, size: 9 }, { ...waiting, size: 4 }] };
      },
    } as unknown as NotesRepo;
    const tools = new Map<string, Handler>();
    const server = { registerTool: (name: string, _c: unknown, h: Handler) => void tools.set(name, h) };
    registerReadTools(server as never, repo, {} as never, appLinks(APP_URL), { vision: false });
    const result = answer(await tools.get('get_note')!({ noteId: 'n-1' }));
    expect(asked).toEqual([{ vision: false }]);
    expect(result.attachments.map((f: { read: string; summary: string | null }) => [f.read, f.summary])).toEqual([
      ['vision', read.summary],
      ['pending', null],
    ]);
  });

  function listRepo(summaries: Record<string, unknown[]> | undefined) {
    const asked: Array<Record<string, unknown> | undefined> = [];
    const repo = {
      listPage: async (_list: unknown, _count: unknown, opts?: Record<string, unknown>) => {
        asked.push(opts);
        return { items: [note, { ...note, id: 'n-2' }], total: 2, ...(opts?.['summaries'] ? { summaries } : {}) };
      },
    } as unknown as NotesRepo;
    return { asked, list: collect(repo).get('list_notes')! };
  }

  it('lists each note\'s files when asked, an empty list for a note with none, and nothing otherwise', async () => {
    const { asked, list } = listRepo({ 'n-1': [read, waiting] });

    const plain = answer(await list({ limit: 25 }));
    expect(asked[0]?.['summaries']).toBeFalsy();
    expect(plain.notes[0].attachments).toBeUndefined();

    const withFiles = answer(await list({ limit: 25, attachmentSummaries: true }));
    expect(asked[1]).toEqual({ summaries: true, vision: true });
    // Filename, status and summary only: the content type is get_note's.
    expect(withFiles.notes[0].attachments).toEqual([
      { filename: 'receipt.jpg', read: 'vision', summary: read.summary },
      { filename: 'scan.pdf', read: 'pending', summary: null },
    ]);
    expect(withFiles.notes[1].attachments).toEqual([]);
  });

  it('lists ten files a note and counts the rest, which get_note has', async () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ ...waiting, filename: `page-${i}.pdf` }));
    const { list } = listRepo({ 'n-1': many });
    const result = answer(await list({ limit: 25, attachmentSummaries: true }));
    expect(result.notes[0].attachments.map((f: { filename: string }) => f.filename)).toEqual(many.slice(0, 10).map((f) => f.filename));
    expect(result.notes[0].moreFiles).toBe(3);
    expect(result.notes[1].moreFiles).toBeUndefined();
  });

  it('gives search results their files only when asked, through the one call', async () => {
    const hit = { id: 'n-1', title: 'Receipt', updatedAt: 2, snippet: 'Acme' };
    const calls: string[] = [];
    const repo = {
      search: async () => (calls.push('search'), [hit]),
      searchWithFiles: async (_q: string, _l: number, _f: unknown, opts: unknown) => {
        calls.push(`searchWithFiles ${JSON.stringify(opts)}`);
        return { results: [hit, { ...hit, id: 'n-2' }], summaries: { 'n-1': [read] } };
      },
    } as unknown as NotesRepo;
    const search = collect(repo).get('search_notes')!;

    expect(answer(await search({ query: 'acme', limit: 20 })).results[0].attachments).toBeUndefined();
    const found = answer(await search({ query: 'acme', limit: 20, attachmentSummaries: true }));
    expect(calls).toEqual(['search', 'searchWithFiles {"vision":true}']);
    expect(found.results[0].attachments).toEqual([{ filename: 'receipt.jpg', read: 'vision', summary: read.summary }]);
    expect(found.results[1].attachments).toEqual([]);
  });

  it('says on get_attachment_text whether an unread file is still to be read or never will be', async () => {
    const files: Record<string, { read: string; text: string | null }> = {
      'read.jpg': { read: 'vision', text: 'Acme Diner receipt' },
      'waiting.pdf': { read: 'pending', text: null },
      'blank.pdf': { read: 'none', text: null },
    };
    const text = collect({} as NotesRepo, {
      textWithRead: async (_note: string, filename: string) => (files[filename] ? { filename, ...files[filename] } : null),
    }).get('get_attachment_text')!;
    const ask = async (filename: string) => answer(await text({ noteId: 'n-1', filename }));

    expect(await ask('read.jpg')).toEqual({ filename: 'read.jpg', indexed: true, read: 'vision', text: 'Acme Diner receipt' });
    expect(await ask('waiting.pdf')).toMatchObject({ indexed: false, read: 'pending', note: expect.stringContaining('Auto-fill') });
    const blank = await ask('blank.pdf');
    expect(blank).toMatchObject({ indexed: false, read: 'none' });
    expect(blank.note).not.toContain('Auto-fill');
    expect((await text({ noteId: 'n-1', filename: 'ghost.pdf' })).isError).toBe(true);
  });

  it('answers get_attachment_text with the name the file is stored under, not a loose one it was asked with', async () => {
    // The store matched a plain space to the narrow one macOS writes (MAK-254).
    const stored = 'Shot 10.22\u202FAM.png';
    const text = collect({} as NotesRepo, {
      textWithRead: async () => ({ filename: stored, read: 'pending', text: null }),
    }).get('get_attachment_text')!;
    expect(answer(await text({ noteId: 'n-1', filename: 'Shot 10.22 AM.png' }))).toMatchObject({ filename: stored, read: 'pending' });
  });

  it('refuses summaries on a compact page, which is for hundreds of ids', async () => {
    const { asked, list } = listRepo({});
    const result = await list({ limit: 500, compact: true, attachmentSummaries: true });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/compact/);
    expect(asked).toEqual([]);
  });
});

describe('get_attachment_text with maxChars and offset (MAK-173)', () => {
  const NOTE = '00000000-0000-4000-8000-000000000001';
  // An opening worth reading, then the terms a receipt spends its other pages on.
  const TEXT = 'Acme Hardware\nTotal $42.00\n' + 'Terms and conditions. '.repeat(20);

  function read() {
    const repo = {
      textWithRead: async (_noteId: string, filename: string) =>
        filename === 'receipt.pdf' ? { filename, read: 'text', text: TEXT } : null,
    };
    return collect({} as NotesRepo, repo).get('get_attachment_text')!;
  }

  it('answers the whole text, with no paging keys, when neither is given', async () => {
    const result = answer(await read()({ noteId: NOTE, filename: 'receipt.pdf' }));
    expect(result).toEqual({ filename: 'receipt.pdf', indexed: true, read: 'text', text: TEXT });
  });

  it('cuts the text and says how much there is and where to go on from', async () => {
    const result = answer(await read()({ noteId: NOTE, filename: 'receipt.pdf', maxChars: 27 }));
    expect(result).toEqual({
      filename: 'receipt.pdf',
      indexed: true,
      read: 'text',
      text: 'Acme Hardware\nTotal $42.00\n',
      totalChars: TEXT.length,
      truncated: true,
      nextOffset: 27,
    });
  });

  it('reads on from an offset, and says when it reached the end', async () => {
    const result = answer(await read()({ noteId: NOTE, filename: 'receipt.pdf', offset: 27, maxChars: 10_000 }));
    expect(result.text).toBe(TEXT.slice(27));
    expect(result).toMatchObject({ offset: 27, totalChars: TEXT.length, truncated: false });
    expect(result).not.toHaveProperty('nextOffset');
  });

  it('says not truncated when maxChars covers the text', async () => {
    const result = answer(await read()({ noteId: NOTE, filename: 'receipt.pdf', maxChars: TEXT.length }));
    expect(result).toMatchObject({ text: TEXT, totalChars: TEXT.length, truncated: false });
  });
});

/*
 * A connection given only some notebooks (MAK-264) is told so beside everything that
 * lists, since an assistant reports what a list leaves out as not existing. One given
 * everything gets the answers it always did, with no field added.
 */
describe('a restricted connection\'s listings', () => {
  const repo = {
    search: async () => [],
    listPage: async () => ({ items: [], total: 0 }),
    notebooksOverview: async () => ({ notebooks: [], unfiled: 0, fields: [] }),
    listTags: async () => [],
    tagCounts: async () => [{ id: 't', name: 'kept', count: 1 }],
  } as unknown as NotesRepo;
  function tools(partial: boolean): Map<string, Handler> {
    const registered = new Map<string, Handler>();
    const server = {
      registerTool(name: string, _config: unknown, handler: Handler) {
        registered.set(name, handler);
        return {} as never;
      },
    };
    registerReadTools(server as never, repo, {} as never, appLinks(APP_URL), { vision: false, partial });
    return registered;
  }
  const calls: Array<[string, Record<string, unknown>]> = [
    ['search_notes', { query: 'boiler', limit: 20 }],
    ['list_notes', { limit: 50, sort: 'updated', order: 'desc' }],
    ['list_notebooks', {}],
    ['list_tags', {}],
    ['list_tags', { tag: ['kept'] }],
  ];

  it('say they are partial, on every tool that lists', async () => {
    for (const [name, args] of calls) {
      const answer = JSON.parse((await tools(true).get(name)!(args)).content[0]!.text);
      expect(answer.access, name).toContain('only some of this account');
    }
  });

  it('say nothing of it for a connection given everything', async () => {
    for (const [name, args] of calls) {
      const answer = JSON.parse((await tools(false).get(name)!(args)).content[0]!.text);
      expect('access' in answer, name).toBe(false);
    }
  });
});
