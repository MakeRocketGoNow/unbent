import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { FieldDef } from '@unbent/shared';
import { FieldsPicker } from './FieldsPicker.js';

/**
 * The sheet's Fields page.
 *
 * What is pinned: that every definition gets a row whatever is set, that a choice writes
 * the filter to the URL and "Any" takes it off again, that a range writes each end on
 * its own, and that a change to one field leaves the others' filters alone. The URL is
 * where the filters live, so it is where a change can be observed: read as `href` for
 * the reason `ActiveFilters.test.tsx` gives.
 */
const def = (id: string, name: string, type: FieldDef['type'], options: string[] = []): FieldDef => ({
  id,
  notebookId: 'nb',
  name,
  type,
  options,
  scale: null,
  currency: null,
  position: 0,
});
const DEFS = [
  def('cat', 'Category', 'select', ['Food', 'Travel']),
  def('paid', 'Reimbursed', 'checkbox'),
  def('amt', 'Amount', 'number'),
  def('on', 'Paid on', 'date'),
  def('who', 'Merchant', 'text'),
];

function harness(
  selected: string[],
  initial = '/notes?notebook=Receipts',
  values?: Record<string, string[] | null> | null,
) {
  const rootRoute = createRootRoute({
    component: () => <FieldsPicker defs={DEFS} selected={selected} values={values} />,
  });
  const history = createMemoryHistory({ initialEntries: [initial] });
  const router = createRouter({ routeTree: rootRoute, history });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rendered = render(<RouterProvider router={router as any} />);
  return { ...rendered, history };
}

const url = (history: { location: { href: string } }) => decodeURIComponent(history.location.href);
const select = (el: HTMLElement) => el as unknown as HTMLSelectElement;
const input = (el: HTMLElement) => el as unknown as HTMLInputElement;

describe('FieldsPicker', () => {
  afterEach(cleanup);

  it('offers every field, with the control its type wants', async () => {
    const { findByLabelText, getByLabelText } = harness([]);
    const cat = select(await findByLabelText('Category'));
    expect([...cat.options].map((o) => o.textContent)).toEqual(['Any', 'Food', 'Travel', 'Is set', 'Is empty']);
    const paid = select(getByLabelText('Reimbursed'));
    // Unchecked already takes in the notes never ticked, so set/empty would ask it twice.
    expect([...paid.options].map((o) => o.textContent)).toEqual(['Any', 'Checked', 'Unchecked']);
    expect([...paid.options].map((o) => o.value)).toEqual(['', 'eq:true', 'ne:true']);
    expect(input(getByLabelText('Amount, minimum')).type).toBe('number');
    expect(input(getByLabelText('Paid on, from')).type).toBe('date');
    const who = select(getByLabelText('Merchant'));
    expect([...who.options].map((o) => o.textContent)).toEqual(['Any', 'Is set', 'Is empty']);
  });

  it("offers the values a text field's notes hold, and picking one filters to it", async () => {
    // `cat` is a select: its choices are its options, whatever the notes hold.
    const values = { who: ['Acme', 'Globex'], cat: ['Stale'] };
    const { findByLabelText, history } = harness([], '/notes?notebook=Receipts', values);
    const who = select(await findByLabelText('Merchant'));
    // The two short answers first, then the notes' values in a group of their own.
    expect([...who.options].map((o) => o.textContent)).toEqual(['Any', 'Is set', 'Is empty', 'Acme', 'Globex']);
    expect(who.querySelector('optgroup')?.label).toBe('Values');
    expect([...who.querySelectorAll('optgroup option')].map((o) => o.textContent)).toEqual(['Acme', 'Globex']);
    const cat = select(await findByLabelText('Category'));
    expect([...cat.options].map((o) => o.textContent)).toEqual(['Any', 'Food', 'Travel', 'Is set', 'Is empty']);
    fireEvent.change(who, { target: { value: 'eq:Globex' } });
    await waitFor(() => expect(url(history)).toContain('who:eq:Globex'));
  });

  it('shows a text value it does not list, from a link, in words rather than as Any', async () => {
    const { findByLabelText } = harness(['who:eq:Initech'], '/notes?notebook=Receipts', { who: ['Acme'] });
    const who = select(await findByLabelText('Merchant'));
    expect(who.value).toBe('eq:Initech');
    expect([...who.options].map((o) => o.textContent)).toEqual(['Any', 'Is set', 'Is empty', 'Merchant: Initech', 'Acme']);
  });

  it('says why a field with too many values lists none, and only that field', async () => {
    const { findByLabelText, getByText, container } = harness([], '/notes?notebook=Receipts', { who: null });
    const who = select(await findByLabelText('Merchant'));
    expect([...who.options].map((o) => o.textContent)).toEqual(['Any', 'Is set', 'Is empty']);
    const note = getByText(/Too many different values to list/);
    expect(who.getAttribute('aria-describedby')).toBe(note.id);
    expect(container.querySelectorAll('.fields-picker-note').length).toBe(1);
  });

  it('says nothing about a field whose values have not been read', async () => {
    const { findByLabelText, container } = harness([], '/notes?notebook=Receipts', null);
    expect(select(await findByLabelText('Merchant')).hasAttribute('aria-describedby')).toBe(false);
    expect(container.querySelector('.fields-picker-note')).toBeNull();
  });

  it('selects a listed value as itself, not as a second option in words', async () => {
    const { findByLabelText } = harness(['who:eq:Acme'], '/notes?notebook=Receipts', { who: ['Acme'] });
    const who = select(await findByLabelText('Merchant'));
    expect(who.value).toBe('eq:Acme');
    expect([...who.options].map((o) => o.textContent)).toEqual(['Any', 'Is set', 'Is empty', 'Acme']);
  });

  it('shows what is set', async () => {
    const { findByLabelText, getByLabelText } = harness(['cat:eq:Food', 'amt:gte:20', 'who:empty']);
    expect((select(await findByLabelText('Category'))).value).toBe('eq:Food');
    expect(input(getByLabelText('Amount, minimum')).value).toBe('20');
    expect(input(getByLabelText('Amount, maximum')).value).toBe('');
    expect((select(getByLabelText('Merchant'))).value).toBe('empty');
  });

  it('still shows a checkbox filter it no longer offers, rather than Any', async () => {
    const { findByLabelText } = harness(['paid:empty']);
    const paid = select(await findByLabelText('Reimbursed'));
    expect(paid.value).toBe('empty');
    expect(paid.options[paid.selectedIndex]!.textContent).toBe('Reimbursed is empty');
  });

  it('writes a choice to the URL and leaves the other fields alone', async () => {
    const { findByLabelText, history } = harness(['amt:gte:20']);
    fireEvent.change(await findByLabelText('Category'), { target: { value: 'eq:Travel' } });
    await waitFor(() => expect(url(history)).toContain('cat:eq:Travel'));
    expect(url(history)).toContain('amt:gte:20');
  });

  it('takes a choice off again with Any', async () => {
    const { findByLabelText, history } = harness(['cat:eq:Food', 'amt:gte:20']);
    fireEvent.change(await findByLabelText('Category'), { target: { value: '' } });
    await waitFor(() => expect(url(history)).not.toContain('cat:'));
    expect(url(history)).toContain('amt:gte:20');
  });

  it('writes each end of a range on its own', async () => {
    const { findByLabelText, getByLabelText, history } = harness(['on:gte:2026-01-01']);
    fireEvent.change(await findByLabelText('Paid on, to'), { target: { value: '2026-03-05' } });
    await waitFor(() => expect(url(history)).toContain('on:lte:2026-03-05'));
    expect(url(history)).toContain('on:gte:2026-01-01');
    // Emptying an end drops only that end.
    fireEvent.change(getByLabelText('Paid on, from'), { target: { value: '' } });
    await waitFor(() => expect(url(history)).not.toContain('on:gte'));
  });
});
