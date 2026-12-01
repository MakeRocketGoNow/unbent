import { useId } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  fieldHasOptions,
  fieldIsFreeText,
  isCurrencyField,
  isRatingField,
  isYearField,
  parseFieldFilter,
  formatFieldFilter,
  type FieldDef,
  type FieldFilter,
} from '@unbent/shared';
import { fieldFilterLabel } from './field-filter.js';
import { FieldTypeIcon } from './icons.js';
import { writeFieldFilter } from '../routes/notes.js';

interface FieldsPickerProps {
  /** The selected notebook's definitions, in their display order. */
  defs: FieldDef[];
  /** The filters as the URL carries them. */
  selected: string[];
  /**
   * The values each text-like field holds across the notebook (`fieldValuesQuery`), to
   * offer as choices, or `null` for a field with too many to list. Absent while it
   * loads, and on a device with no local library; such a field then offers Is set and
   * Is empty alone.
   */
  values?: Readonly<Record<string, readonly string[] | null>> | null | undefined;
}

/**
 * Narrow the list by the selected notebook's fields: a page of the filter sheet.
 *
 * One row per field, each carrying the control its type wants. A select, a multi-select,
 * a checkbox and the text-like types get a `<select>`: "Any", then the values it can
 * equal (for a multi-select, the options it can hold), then whether it is set or empty
 * at all, except a checkbox, whose Unchecked already takes in the notes never ticked; a
 * text-like field's values, the ones its notes already hold, follow in a group of their
 * own (see `ChoiceControl`). A number and a date get a pair of bounds, either end open,
 * the way the date range page's custom fields work: a range is two fields, and a row
 * that returned to the root after the first would take the second away mid-edit.
 *
 * Text offered Is set and Is empty alone until 2026-12, on the grounds that the search
 * box reads field values. It does, but it also reads every body and every file's text,
 * so "Acme" found the invoices from Acme and every other note that named it, and a
 * receipts notebook had no way to say "Merchant is Acme". The held values are that
 * way. Text "contains" is still not offered: it would be a second, worse search box.
 *
 * Every change writes the URL at once, as `DatePicker` does; there is no Apply. The chips
 * above the list report what is set, so a change is visible the moment it is made, and
 * an Apply button would be a second place to say what the list already shows.
 *
 * The rows are the definitions, not the filters. A page listing only what is set would
 * have nothing on it the first time, which is when it is opened.
 */
export function FieldsPicker({ defs, selected, values }: FieldsPickerProps) {
  const navigate = useNavigate();
  const current = selected
    .map((raw) => parseFieldFilter(raw))
    .filter((f): f is FieldFilter => f !== null);

  /** Replaces this field's filters of the given ops with `next`, keeping everything else. */
  const write = (fieldId: string, ops: FieldFilter['op'][], next: FieldFilter[]) => {
    const kept = current.filter((f) => !(f.fieldId === fieldId && ops.includes(f.op)));
    void navigate({
      to: '/notes',
      search: (prev) => ({
        ...prev,
        field: writeFieldFilter([...kept, ...next].map(formatFieldFilter)),
      }),
    });
  };

  return (
    <div className="fields-picker">
      {defs.map((def) => {
        const mine = current.filter((f) => f.fieldId === def.id);
        const ranged = def.type === 'number' || def.type === 'date';
        return (
          <div className="fields-picker-row" key={def.id}>
            <span className="fields-picker-name">
              {/* The kind, as the sort menu and the notebook's page draw it, not the storage. */}
              <FieldTypeIcon
                type={def.type}
                rating={isRatingField(def)}
                currency={isCurrencyField(def)}
                year={isYearField(def)}
              />
              {def.name}
            </span>
            {ranged ? (
              <RangeControl def={def} mine={mine} write={write} />
            ) : (
              <ChoiceControl def={def} mine={mine} write={write} held={values?.[def.id]} />
            )}
          </div>
        );
      })}
    </div>
  );
}

type Write = (fieldId: string, ops: FieldFilter['op'][], next: FieldFilter[]) => void;

/**
 * A select whose options are the ways this field can be narrowed. Option values carry
 * the op and, for equality, the value after a colon: the same shape as the wire form,
 * so reading one back is `parseFieldFilter` with the id put in front.
 *
 * A checkbox offers two answers and no "Is set" or "Is empty". Unchecked is `ne:true`,
 * which takes in the notes whose box was never touched: a box stores `false` once it has
 * been ticked and unticked, and nobody looking for "not used" means only those. With
 * set/empty beside them, Unchecked and Is empty read as the same question and gave
 * different answers.
 *
 * A text-like field's choices are `held`, the values its notes hold, since it has no
 * options of its own. They are listed only for the text-like types: a select's choices
 * are its options, held or not, and a held value its options no longer name is already
 * drawn by the fallback below when a link carries it.
 *
 * Held values come after Is set and Is empty, in a group of their own, where a select's
 * options come before them. A select's list is the person's own and at most a hundred
 * long; a merchant field's can be five hundred, and Is empty after all of them was a
 * scroll to the end of the list (and typing "I" stopped at the merchants first). The
 * group's heading says where the two short answers end and the notes' values begin.
 */
function ChoiceControl({
  def,
  mine,
  write,
  held,
}: {
  def: FieldDef;
  mine: FieldFilter[];
  write: Write;
  held?: readonly string[] | null | undefined;
}) {
  const noteId = useId();
  const one = mine[0];
  const checkbox = def.type === 'checkbox';
  const value = one ? formatFieldFilter(one).slice(def.id.length + 1) : '';
  const options = fieldHasOptions(def.type) ? def.options : [];
  const heldChoices = fieldIsFreeText(def.type) ? (held ?? []) : [];
  const values = [
    ...options.map((o) => ({ value: `eq:${o}`, label: o })),
    ...(checkbox
      ? [
          { value: 'eq:true', label: 'Checked' },
          { value: 'ne:true', label: 'Unchecked' },
        ]
      : [
          { value: 'set', label: 'Is set' },
          { value: 'empty', label: 'Is empty' },
        ]),
  ];
  // A filter from a link that none of these spell (an older link's `eq:false`, an
  // assistant's `empty` on a checkbox) is still drawn, in words, rather than as Any while
  // it narrows the list.
  const listed = heldChoices.map((h) => ({ value: `eq:${h}`, label: h }));
  if (one && value && !values.some((v) => v.value === value) && !listed.some((v) => v.value === value)) {
    values.push({ value, label: fieldFilterLabel(formatFieldFilter(one), [def]) });
  }
  /*
   * Past `FILTER_VALUES_MAX` the field lists nothing, and without a word it would look
   * like a field nothing had been typed into, beside another that lists its values.
   */
  const tooMany = held === null && fieldIsFreeText(def.type);
  const control = (
    <select
      className="notebook-scope"
      aria-label={def.name}
      aria-describedby={tooMany ? noteId : undefined}
      value={value}
      onChange={(e) => {
        const next = e.target.value ? parseFieldFilter(`${def.id}:${e.target.value}`) : null;
        write(def.id, ['eq', 'ne', 'set', 'empty', 'gte', 'lte'], next ? [next] : []);
      }}
    >
      <option value="">Any</option>
      {values.map((v) => (
        <option key={v.value} value={v.value}>
          {v.label}
        </option>
      ))}
      {listed.length > 0 && (
        <optgroup label="Values">
          {listed.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
  if (!tooMany) return control;
  return (
    <>
      {control}
      <p className="small muted fields-picker-note" id={noteId}>
        Too many different values to list. Search finds one.
      </p>
    </>
  );
}

/** Two bounds, either end open. A number's are numbers; a date's are days. */
function RangeControl({ def, mine, write }: { def: FieldDef; mine: FieldFilter[]; write: Write }) {
  const from = mine.find((f) => f.op === 'gte')?.value ?? '';
  const to = mine.find((f) => f.op === 'lte')?.value ?? '';
  const type = def.type === 'date' ? 'date' : 'number';
  const bound = (op: 'gte' | 'lte', raw: string) =>
    write(def.id, [op], raw ? [{ fieldId: def.id, op, value: raw }] : []);
  return (
    <div className="date-range">
      <label>
        <span className="small">{def.type === 'date' ? 'From' : 'Min'}</span>
        <input
          type={type}
          value={from}
          aria-label={`${def.name}, ${def.type === 'date' ? 'from' : 'minimum'}`}
          max={to || undefined}
          onChange={(e) => bound('gte', e.target.value)}
        />
      </label>
      <label>
        <span className="small">{def.type === 'date' ? 'To' : 'Max'}</span>
        <input
          type={type}
          value={to}
          aria-label={`${def.name}, ${def.type === 'date' ? 'to' : 'maximum'}`}
          min={from || undefined}
          onChange={(e) => bound('lte', e.target.value)}
        />
      </label>
    </div>
  );
}
