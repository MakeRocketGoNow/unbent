import { afterEach, describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { fieldValuesQuery } from './queries.js';
import { installTestLibrary } from './store/test-library.js';

/**
 * What the Fields page is given to list. With no library the answer is `null`, never a
 * request: the server would read every value of the notebook for a list few people use,
 * so such a device keeps the field's Is set and Is empty, as it had before.
 */
describe('fieldValuesQuery', () => {
  let lib: { uninstall: () => void } | null = null;
  afterEach(() => {
    lib?.uninstall();
    lib = null;
  });

  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

  it('answers null on a device with no library', async () => {
    await expect(client().fetchQuery(fieldValuesQuery('Receipts', ['who'], true))).resolves.toBeNull();
  });

  it("lists the notebook's values, found by its name without case", async () => {
    lib = installTestLibrary({
      notebooks: [{ id: 'nb', name: 'Receipts', purpose: null, emoji: null, fieldDefs: [] }],
      notes: [
        { id: 'a', title: 'a', body: '', createdAt: 1, updatedAt: 1, tagIds: [], notebookId: 'nb', files: [], fields: [{ fieldId: 'who', name: 'Merchant', type: 'text', value: 'Acme', notebookId: 'nb', notebook: 'Receipts' }] },
      ],
    });
    await expect(client().fetchQuery(fieldValuesQuery('receipts', ['who'], true))).resolves.toEqual({ who: ['Acme'] });
  });

  it('is not asked while the page that shows it is closed', () => {
    expect(fieldValuesQuery('Receipts', ['who'], false).enabled).toBe(false);
    expect(fieldValuesQuery('Receipts', [], true).enabled).toBe(false);
    expect(fieldValuesQuery('Receipts', ['who'], true).enabled).toBe(true);
  });
});
