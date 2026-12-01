import { describe, expect, it } from 'vitest';
import type { FeedAttachment, FeedNote, FeedNotebook, FeedTag, FeedView } from '@unbent/shared';
import { count, fieldSums, heldValues, list, lookups, notebookFields, notebookFiles, notebookList, sameNotebookName, summaries, tagSummaries, toNote, toSummary, viewList, type Snapshot } from './derive.js';

const nb = (id: string, name: string, fieldDefs: FeedNotebook['fieldDefs'] = []): FeedNotebook => ({ id, name, purpose: null, emoji: null, fieldDefs });
const tag = (id: string, name: string, color: number | null = null): FeedTag => ({ id, name, color });
const note = (id: string, over: Partial<FeedNote> = {}): FeedNote => ({ id, title: id, body: '', createdAt: 1, updatedAt: 1, tagIds: [], notebookId: null, files: [], ...over });
const savedView = (id: string, notebookId: string, position: number, name = id): FeedView => ({ id, notebookId, name, position, query: {}, updatedAt: 1 });
const file = (id: string, noteId: string, createdAt = 1): FeedAttachment => ({ id, noteId, filename: `${id}.pdf`, contentType: 'application/pdf', size: 1, hasText: false, createdAt });

const amount = { id: 'amount', notebookId: 'nb1', name: 'Amount', type: 'number' as const, options: [], scale: null, currency: null, position: 0 };
const kind = { id: 'kind', notebookId: 'nb1', name: 'Kind', type: 'multiselect' as const, options: ['a', 'b'], scale: null, currency: null, position: 1 };

const s: Snapshot = {
  notebooks: [nb('nb1', 'receipts', [amount, kind]), nb('nb2', 'Taxes')],
  tags: [tag('t1', 'home'), tag('t2', 'acme'), tag('t3', 'unused')],
  attachments: [file('f2', 'a', 2), file('f1', 'a', 1), file('f3', 'c')],
  views: [],
  notes: [
    note('a', { title: 'beta', body: 'Hello **world**', createdAt: 10, updatedAt: 50, tagIds: ['t1', 't2'], notebookId: 'nb1', fields: [{ fieldId: 'amount', name: 'Old name', type: 'number', value: 12, notebookId: 'nb1', notebook: 'old' }] }),
    note('b', { title: 'Alpha', createdAt: 20, updatedAt: 40, tagIds: ['t1'], notebookId: 'nb1', fields: [{ fieldId: 'amount', name: 'Amount', type: 'number', value: 3, notebookId: 'nb1', notebook: 'receipts' }, { fieldId: 'kind', name: 'Kind', type: 'multiselect', value: ['a'], notebookId: 'nb1', notebook: 'receipts' }] }),
    note('c', { title: 'gamma', createdAt: 30, updatedAt: 30, notebookId: 'nb2' }),
    note('d', { title: 'delta', createdAt: 5, updatedAt: 60, tagIds: ['t1'], deletedAt: 100 }),
    note('e', { title: 'epsilon', createdAt: 40, updatedAt: 45 }),
  ],
};

describe('derive', () => {
  it('builds the whole note as GET /notes/:id would, naming tags, notebook and fields from what it holds', () => {
    const n = toNote([...s.notes][0]!, lookups(s));
    expect(n).toMatchObject({ id: 'a', tags: ['acme', 'home'], notebook: 'receipts', notebookId: 'nb1', body: 'Hello **world**' });
    expect(n.fields).toEqual([expect.objectContaining({ fieldId: 'amount', name: 'Amount', value: 12, notebook: 'receipts' })]);
    expect(n).not.toHaveProperty('tagIds');
    expect(n).not.toHaveProperty('files');
  });

  it('lists live notes by created desc by default, and a page of them with excerpt, names and files', () => {
    const rows = list(s, {}, {});
    expect(rows.map((r) => r.id)).toEqual(['e', 'c', 'b', 'a']);
    const page = summaries(rows, 2, 2, lookups(s));
    expect(page.map((r) => r.id)).toEqual(['b', 'a']);
    expect(page[1]).toMatchObject({ excerpt: 'Hello world', tags: ['acme', 'home'], notebook: 'receipts', attachments: [{ filename: 'f1.pdf', contentType: 'application/pdf' }, { filename: 'f2.pdf', contentType: 'application/pdf' }] });
    expect(page[1]).not.toHaveProperty('body');
    expect(page[0]).not.toHaveProperty('attachments');
  });

  it('computes a row’s excerpt once, for as long as the row is the same object', () => {
    const row = [...s.notes][0]!;
    const l = lookups(s);
    expect(toSummary(row, l).excerpt).toBe(toSummary(row, l).excerpt);
    expect(toSummary({ ...row, body: 'Changed' }, l).excerpt).toBe('Changed');
  });

  it('sorts by title case-insensitively, by updated, and ascending when asked', () => {
    expect(list(s, {}, { sort: 'title', order: 'asc' }).map((r) => r.id)).toEqual(['b', 'a', 'e', 'c']);
    expect(list(s, {}, { sort: 'updated' }).map((r) => r.id)).toEqual(['a', 'e', 'b', 'c']);
    expect(list(s, {}, { order: 'asc' }).map((r) => r.id)).toEqual(['a', 'b', 'c', 'e']);
  });

  it('sorts by a field with the valueless last whichever way', () => {
    expect(list(s, {}, { sortField: 'amount', order: 'asc' }).map((r) => r.id)).toEqual(['b', 'a', 'c', 'e']);
    expect(list(s, {}, { sortField: 'amount', order: 'desc' }).map((r) => r.id)).toEqual(['a', 'b', 'e', 'c']);
  });

  it('sorts by a select in its options\u2019 order, with values that are no longer options after them, then the valueless', () => {
    // The store's test of the same name, value for value: an order no alphabet gives,
    // two options apart only by case, two values retired, two notes with none.
    const status = { id: 'status', notebookId: 'nb3', name: 'Status', type: 'select' as const, options: ['Want to Watch', 'Watching', 'watched', 'Watched', 'Gave Up'], scale: null, currency: null, position: 0 };
    const held = ['Watched', 'Want to Watch', null, 'Gave Up', 'Watching', 'watched', 'Want to Watch', null, 'Old', 'Watching', 'Ancient'];
    const watching: Snapshot = {
      ...s,
      notebooks: [nb('nb3', 'Watch List', [status])],
      notes: held.map((value, i) =>
        note(`n${String(i).padStart(2, '0')}`, {
          notebookId: 'nb3',
          ...(value ? { fields: [{ fieldId: 'status', name: 'Status', type: 'select', value, notebookId: 'nb3', notebook: 'Watch List' }] } : {}),
        }),
      ),
    };
    const at = (rows: { id: string }[]) => rows.map((r) => Number(r.id.slice(1)));
    expect(at(list(watching, {}, { sortField: 'status', order: 'asc' }))).toEqual([1, 6, 4, 9, 5, 0, 3, 10, 8, 2, 7]);
    // Descending turns the options round and each run with them; the two tails stay last.
    expect(at(list(watching, {}, { sortField: 'status', order: 'desc' }))).toEqual([3, 0, 5, 9, 4, 6, 1, 8, 10, 7, 2]);
  });

  it('filters by notebook (case-insensitively, and unfiled), by tags ANDed, by field, and by date on the sort\'s date', () => {
    expect(list(s, { notebook: 'RECEIPTS' }, {}).map((r) => r.id)).toEqual(['b', 'a']);
    expect(list(s, { notebook: '[unfiled]' }, {}).map((r) => r.id)).toEqual(['e']);
    expect(list(s, { tag: ['home', 'acme'] }, {}).map((r) => r.id)).toEqual(['a']);
    expect(list(s, { tag: ['home'] }, {}).map((r) => r.id)).toEqual(['b', 'a']);
    expect(list(s, { field: ['amount:gte:10'] }, {}).map((r) => r.id)).toEqual(['a']);
    expect(list(s, { field: ['amount:lte:10'] }, {}).map((r) => r.id)).toEqual(['b']);
    expect(list(s, { field: ['kind:eq:a'] }, {}).map((r) => r.id)).toEqual(['b']);
    expect(list(s, { field: ['amount:set'] }, {}).map((r) => r.id)).toEqual(['b', 'a']);
    expect(list(s, { field: ['amount:empty'] }, {}).map((r) => r.id)).toEqual(['e', 'c']);
    // `ne` holds for a note with no value, as the server's NOT EXISTS has it.
    expect(list(s, { field: ['kind:ne:a'] }, {}).map((r) => r.id)).toEqual(['e', 'c', 'a']);
    // created is the default sort's date; under the title sort the range reads updated.
    expect(list(s, { from: '1970-01-01', to: '1970-01-01' }, {}).map((r) => r.id)).toEqual(['e', 'c', 'b', 'a']);
    expect(list(s, { to: '1969-12-31' }, {}).map((r) => r.id)).toEqual([]);
  });

  it('lists the trash by deletion, newest first, and counts exactly', () => {
    expect(list(s, { trashed: true }, {}).map((r) => r.id)).toEqual(['d']);
    expect(list(s, { trashed: true }, {})[0]).toMatchObject({ deletedAt: 100 });
    expect(count(s, {})).toBe(4);
    expect(count(s, { trashed: true })).toBe(1);
    expect(count(s, { notebook: 'receipts' })).toBe(2);
  });

  it('derives tag and notebook counts from live notes, in the server\'s orders', () => {
    expect(tagSummaries(s)).toEqual([
      { id: 't1', name: 'home', count: 2, color: null },
      { id: 't2', name: 'acme', count: 1, color: null },
    ]);
    expect(notebookList(s)).toEqual({
      notebooks: [
        { id: 'nb1', name: 'receipts', purpose: null, emoji: null, count: 2, fields: 2 },
        { id: 'nb2', name: 'Taxes', purpose: null, emoji: null, count: 1, fields: 0 },
      ],
      unfiled: 1,
    });
    expect(notebookFields(s, 'nb1', false)).toEqual([amount, kind]);
    expect(notebookFields(s, 'nb1', true)).toEqual([{ ...amount, valueCount: 2 }, { ...kind, valueCount: 1 }]);
    expect(notebookFields(s, 'nope', false)).toBeNull();
  });

  it('lists the saved views as GET /views does: by notebook, then place, then name, and only under a notebook it holds', () => {
    const views: Snapshot = {
      ...s,
      views: [
        savedView('v3', 'nb2', 0, 'Tax year'),
        savedView('v2', 'nb1', 1, 'Personal'),
        savedView('gone', 'nb-deleted', 0),
        savedView('v1', 'nb1', 0, 'Business'),
        // Two at one place for a moment (a move here meeting a save on another device): the name decides.
        savedView('v5', 'nb1', 1, 'acme'),
      ],
    };
    expect(viewList(views).map((v) => v.id)).toEqual(['v1', 'v5', 'v2', 'v3']);
    expect(viewList(s)).toEqual([]);
  });

  it('finds a notebook by name as COLLATE NOCASE does: ASCII case folded, nothing else', () => {
    expect(sameNotebookName('Receipts', 'RECEIPTS')).toBe(true);
    expect(sameNotebookName('Café', 'CAFÉ')).toBe(false);
    expect(sameNotebookName('Straße', 'STRASSE')).toBe(false);
    // The filter and the sidebar's count agree, whichever way a name is spelt.
    const mixed: Snapshot = { ...s, notes: [...s.notes].map((n) => (n.id === 'b' ? { ...n, notebookName: 'RECEIPTS' } : n)) };
    expect(list(mixed, { notebook: 'receipts' }, {}).map((r) => r.id)).toEqual(['b', 'a']);
    expect(notebookList(mixed).notebooks.find((nb) => nb.id === 'nb1')?.count).toBe(2);
  });

  it('finds a tag by name as COLLATE NOCASE does, and shows a name given here as the library spells it', () => {
    // The filter, as the server's (MAK-127): `?tag=HOME` lists home's notes.
    expect(list(s, { tag: ['HOME', 'Acme'] }, {}).map((r) => r.id)).toEqual(['a']);
    expect(count(s, { tag: ['Home'] })).toBe(2);
    // A write made here that named a held tag in another case, and one name twice: the
    // note shows the tag the server will attach, once, and the counts agree.
    const written: Snapshot = {
      ...s,
      tags: [...s.tags, tag('t4', 'Café')],
      notes: [...s.notes].map((n) => (n.id === 'e' ? { ...n, tagNames: ['HOME', 'home', 'new one', 'CAFÉ'] } : n)),
    };
    const l = lookups(written);
    expect(toNote([...written.notes].find((n) => n.id === 'e')!, l).tags).toEqual(['CAFÉ', 'home', 'new one']);
    expect(list(written, { tag: ['home'] }, {}).map((r) => r.id)).toEqual(['e', 'b', 'a']);
    expect(tagSummaries(written).find((t) => t.id === 't1')?.count).toBe(3);
    // Outside ASCII nothing is folded, as the index folds nothing there: CAFÉ is not Café.
    expect(tagSummaries(written).find((t) => t.id === 't4')).toBeUndefined();
  });

  it('counts a field’s values on trashed notes too, as the server does', () => {
    const withTrashed: Snapshot = { ...s, notes: [...s.notes, { ...[...s.notes][3]!, id: 'f', notebookId: 'nb1', fields: [{ fieldId: 'amount', name: 'Amount', type: 'number', value: 1, notebookId: 'nb1', notebook: 'receipts' }] }] };
    expect(notebookFields(withTrashed, 'nb1', true)?.find((f) => f.id === 'amount')?.valueCount).toBe(3);
  });

  it('sizes a notebook by the files of its live notes', () => {
    // Note `a` holds f1 and f2 and is in nb1; `c` holds f3 and is in nb2.
    expect(notebookFiles(s, 'nb1')).toEqual({ files: 2, bytes: 2 });
    expect(notebookFiles(s, 'nb2')).toEqual({ files: 1, bytes: 1 });
    expect(notebookFiles(s, 'nowhere')).toEqual({ files: 0, bytes: 0 });
    const trashed: Snapshot = { ...s, notes: [...s.notes].map((n) => (n.id === 'c' ? { ...n, deletedAt: 5 } : n)) };
    expect(notebookFiles(trashed, 'nb2')).toEqual({ files: 0, bytes: 0 });
  });

  it('sums the named fields over the rows, leaving out a field nobody holds and a value that is not a number', () => {
    const rows = [
      { fields: [{ fieldId: 'amount', value: 12.5 }, { fieldId: 'kind', value: ['a'] }] },
      { fields: [{ fieldId: 'amount', value: '3' }] },
      { fields: [{ fieldId: 'amount', value: 'n/a' }] },
      { fields: null },
      {},
    ];
    expect(fieldSums(rows, new Set(['amount', 'kind', 'rating']))).toEqual(new Map([['amount', 15.5]]));
    expect(fieldSums(rows, new Set())).toEqual(new Map());
  });

  it('lists the values a field holds once each, by name, for the filter sheet', () => {
    const v = (fieldId: string, value: unknown) => ({ fieldId, value });
    const rows = [
      { fields: [v('who', 'Store 10'), v('kind', ['a'])] },
      { fields: [v('who', 'acme')] },
      { fields: [v('who', 'Store 9'), v('ref', 'x1')] },
      { fields: [v('who', 'Acme')] },
      { fields: [v('who', 'acme'), v('ref', 'x2')] },
      // A draft's blank value, held on this device until its save comes back trimmed.
      { fields: [v('who', '  ')] },
      { fields: null },
      {},
    ];
    const got = heldValues(rows, new Set(['who', 'kind', 'ref', 'none']));
    // Case kept apart, since `eq` is exact; numbers by value; a list value is not text.
    expect(got.get('who')).toEqual(['Acme', 'acme', 'Store 9', 'Store 10']);
    expect(got.has('kind')).toBe(false);
    expect(got.has('none')).toBe(false);
    expect(got.get('ref')).toEqual(['x1', 'x2']);
    expect(heldValues(rows, new Set())).toEqual(new Map());
  });

  it('marks a field with more values than a list can offer, rather than cutting it short', () => {
    const rows = ['a', 'b', 'c', 'a'].map((value) => ({ fields: [{ fieldId: 'ref', value }, { fieldId: 'who', value: 'acme' }] }));
    const got = heldValues(rows, new Set(['ref', 'who']), 2);
    expect(got.get('ref')).toBeNull();
    expect(got.get('who')).toEqual(['acme']);
    expect(heldValues(rows, new Set(['ref']), 3).get('ref')).toEqual(['a', 'b', 'c']);
  });
});
