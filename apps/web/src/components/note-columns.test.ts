import { describe, it, expect } from 'vitest';
import type { FieldDef } from '@unbent/shared';
import { noteColumns, phoneColumns, totalable } from './note-columns.js';

const def = (id: string, name: string, type: FieldDef['type'], position: number): FieldDef => ({
  id,
  notebookId: 'nb',
  name,
  type,
  options: [],
  scale: null,
  currency: null,
  position,
});

describe('noteColumns', () => {
  it('puts the name first, the fields in notebook order, then tags and the dates', () => {
    const cols = noteColumns([def('b', 'Status', 'select', 1), def('a', 'Cost', 'number', 0)]);
    expect(cols.map((c) => c.label)).toEqual(['Name', 'Cost', 'Status', 'Tags', 'Updated', 'Created']);
    expect(cols[1]?.def?.id).toBe('a');
  });

  it('sorts by the field for a field column, and by the named sort otherwise', () => {
    const cols = noteColumns([def('a', 'Cost', 'number', 0)]);
    expect(cols[0]?.sortTarget).toEqual({ kind: 'note', sort: 'title' });
    expect(cols[1]?.sortTarget).toEqual({ kind: 'field', fieldId: 'a' });
    expect(cols.find((c) => c.kind === 'tags')?.sortTarget).toBeUndefined();
  });

  it('aligns numbers to the end and checkboxes to the centre', () => {
    const cols = noteColumns([
      def('n', 'Cost', 'number', 0),
      def('c', 'Packed', 'checkbox', 1),
      def('t', 'Where', 'text', 2),
    ]);
    expect(cols.slice(1, 4).map((c) => c.align)).toEqual(['end', 'center', 'start']);
  });
});

describe('phoneColumns', () => {
  const cols = noteColumns([
    def('type', 'Type', 'select', 0),
    def('where', 'Where', 'multiselect', 1),
    def('cost', 'Cost', 'number', 2),
  ]);
  const labels = (filters: string[]) => phoneColumns(cols, filters).map((c) => c.label);

  it('leaves out a field the list is filtered to one value of', () => {
    expect(labels(['type:eq:Movie'])).toEqual(['Name', 'Where', 'Cost', 'Tags', 'Updated', 'Created']);
  });

  it('keeps a field filtered any other way, since its values still differ', () => {
    expect(labels(['type:ne:Movie', 'cost:gte:10', 'type:set'])).toEqual(cols.map((c) => c.label));
  });

  it('keeps a field that holds several values, which a match may have others of', () => {
    expect(labels(['where:eq:Streaming'])).toEqual(cols.map((c) => c.label));
  });

  it('is the same columns when nothing is filtered, or a filter cannot be read', () => {
    expect(phoneColumns(cols, [])).toBe(cols);
    expect(labels(['nonsense'])).toEqual(cols.map((c) => c.label));
  });
});

describe('totalable', () => {
  it('totals a plain number and an amount, not a rating or a year', () => {
    const [cost, money, stars, year] = noteColumns([
      def('n', 'Cost', 'number', 0),
      { ...def('m', 'Price', 'number', 1), currency: 'USD' },
      { ...def('r', 'Stars', 'number', 2), scale: { max: 5, step: 1 } },
      { ...def('y', 'Tax year', 'number', 3), style: 'year' },
    ]).slice(1);
    expect([cost, money, stars, year].map((c) => totalable(c!))).toEqual([true, true, false, false]);
  });
});
