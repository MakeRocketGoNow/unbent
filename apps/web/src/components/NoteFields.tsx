import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  FIELD_TYPES,
  FIELD_TYPE_LABELS,
  fieldHasOptions,
  fieldNameSchema,
  isCurrencyField,
  isYearField,
  isRatingField,
  type FieldDef,
  type FieldType,
  type FieldValue,
  type NoteFieldValue,
} from '@unbent/shared';
import { Button } from './Button';
import { CountChevronIcon, FieldTypeIcon, PlusRowIcon } from './icons.js';
import { FieldCellInput } from './FieldCellInput.js';
import { amountText, currencySymbol, formatFieldValue } from './format-field.js';
import { usePersistentState } from '../usePersistentState.js';
import { filledStyle } from './filled.js';
import { CLAMP_SETTLE_MS, CLAMP_SHARE, CLAMP_SHARE_PHONE, THUMB_ROWS_QUERY, rowsThatFit } from './fields-clamp.js';

export interface NoteFieldsProps {
  /** The note's notebook's definitions, in order. Undefined while they load. */
  definitions: FieldDef[] | undefined;
  /** The draft's values by field id; null is a cleared value. */
  values: Record<string, FieldValue | null>;
  /**
   * The values the server reported on the note. Only consulted for ids that are not in
   * `definitions`: those are values from a notebook the note has left, and this is where
   * their names come from.
   */
  carried: NoteFieldValue[];
  /** The notebook the note is filed in, or null. A field can only be added to a notebook. */
  notebookId: string | null;
  readOnly?: boolean;
  onChange: (fieldId: string, value: FieldValue | null) => void;
  /** Rejects with a message to show beside the form. */
  onAddField: (input: { name: string; type: FieldType; options: string[] }) => Promise<void>;
  /** Rendered last: the way to the notebook's field settings. */
  manage?: ReactNode;
  /**
   * The fields an Auto-fill press just wrote, marked for a moment (`.filled`), and where in
   * the press's order the first of them falls: the title and the filing rows above take
   * the places before it, so the marks run down the record as one sequence.
   */
  filled?: { ids: ReadonlySet<string>; start: number };
  /**
   * Rows rendered first, inside the same grid, so their labels share the fields' column.
   *
   * The phone puts the notebook and the tags here, as the first two properties of the
   * record: on a desktop they have a row of their own above the body, but on a phone
   * that row was a button opening a sheet for two controls, and two controls belong in
   * the list beside the others. Rows passed here draw themselves as `.note-field` rows.
   */
  lead?: ReactNode;
}

/**
 * A note's custom fields, as a property list.
 *
 * Drawn the way Notion draws a page's properties, which is what the people who will use
 * fields arrive knowing: a glyph for the type, the field's name, and the value as the
 * thing it is (text, a chip, a checkbox, a link) with no box around it. It used to be
 * a form, every value in a bordered input. That reads at five fields and fails at thirty:
 * thirty boxed inputs is a tax return, thirty rows of name and value is a record. The
 * glyphs came back for the same reason the drawer got them: a column with a picture
 * beside each word is scanned by looking, and "Amount" beside a hash reads as a number
 * without a type in brackets.
 *
 * What is *not* copied is Notion's editing mechanic. There, a click opens a separate
 * editor for every property, which on a phone is a dance of overlays and pickers. Here
 * the value is the control, all the time: it looks like text at rest and shows its edge
 * on hover and focus, so editing is a click into the value and typing, and nothing opens
 * over the thing being edited. The same rule the label editor follows.
 *
 * A value that is missing says "Empty" rather than showing a blank patch of screen, so
 * filled and unfilled are told apart at a glance. Empty rows could once be hidden, by a
 * toggle offered from eight fields up; it went when the limit below arrived. The two hid
 * rows by different rules, so "3 more" no longer said what was out of sight; that one was
 * a single switch for every notebook where this is remembered per notebook; and its
 * phrase was what pushed "Manage fields" to a second line on a phone.
 *
 * A long list is limited to a share of the note's column, in whole rows, with the rest
 * one press away in the last row ("3 more"): see `fields-clamp.ts` for why it is
 * rows and not a box that scrolls. Limited is the default, and showing the whole list is
 * remembered per notebook, on the device: a wish list with a dozen fields wants the
 * limit on most visits, a notebook whose fields are the point of it wants them all, and
 * neither answer is the other's. A row past the cut stays mounted and is not drawn, so
 * a value half typed there is not lost to a window being resized.
 *
 * A value the note carries from a notebook it has since left is shown, not hidden (it is
 * the note's data), but as text with a Clear rather than as a control. Editing it would
 * mean editing a field the note's notebook does not have, and moving the note back is the
 * way to do that.
 *
 * Adding a field happens here as well as in settings, because the moment someone wants a
 * field is the moment they are looking at the note that needs it. The form opens as one
 * more row of the list, in the list's own columns (see `AddFieldRow`).
 */
export function NoteFields({
  definitions,
  values,
  carried,
  notebookId,
  readOnly = false,
  onChange,
  onAddField,
  manage,
  lead,
  filled,
}: NoteFieldsProps) {
  const defs = notebookId ? definitions : [];
  // The notebooks whose list is shown whole, by id; the Inbox is the empty string. A
  // list rather than one switch, for the reason given above: the answer is the
  // notebook's, not the person's. A deleted notebook's id is never taken out: this
  // component is not told which notebooks exist, and the cost is a few dozen bytes for
  // each notebook someone both opened up and later deleted.
  const [wholeIn, setWholeIn] = usePersistentState<string[]>(
    'noteFieldsWhole',
    [],
    (raw) => (Array.isArray(raw) && raw.every((id) => typeof id === 'string') ? raw : undefined),
  );
  /*
   * The notebook a field was just added to here, whose list is shown whole until the
   * person leaves it or asks for fewer. A new field is the last row, which is the first
   * the limit hides: without this, adding one to a limited list would make nothing
   * appear. Not written to the preference, since adding a field is not asking for the
   * whole list on every later visit.
   */
  const [revealed, setRevealed] = useState<string | null>(null);
  /*
   * Whether the add-field row is open. Held here rather than in the row, because the
   * foot draws different cells in each state (the "+ Add field" row at rest, the form's
   * cells while open) and the cells are the foot's to arrange.
   */
  const [adding, setAdding] = useState(false);

  // Worked out before the early returns below, over an empty list while the definitions
  // load, because the measuring hook has to be called on every render.
  const fields = defs ?? [];
  const known = new Set(fields.map((d) => d.id));
  const foreign = carried.filter(
    (v) => !known.has(v.fieldId) && values[v.fieldId] !== null && values[v.fieldId] !== undefined,
  );
  const own = fields.length + foreign.length;
  const [gridRef, fit] = useRowsThatFit(defs ? own : null, values);

  /*
   * An Auto-fill press that wrote past the cut shows the whole list, as an added field
   * does and for as long. The marks on what a press wrote are there so the eye goes to
   * them and Undo has something visible to undo; a mark on a row that is not drawn does
   * neither, and the person was left to open the list to learn what had been written.
   * Through `revealed` rather than by reading `filled` at render: the marks clear after
   * a moment, and a list that closed again with them would jump twice for one press.
   *
   * Once per press, so "Fewer" pressed while the marks are still showing holds. The
   * press is known by its set of ids, which the workspace keeps the same for as long as
   * the marks last; `filled` itself is a new object on every render there, and keyed on
   * that the list reopened on the next render after it was closed. `fit` is a
   * dependency because the cut for what the press wrote (taller rows, another notebook)
   * is measured after the render that brought the press.
   */
  const filledIds = filled?.ids;
  const revealedFor = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!filledIds || fit === null || revealedFor.current === filledIds) return;
    if (fields.slice(fit).some((def) => filledIds.has(def.id))) {
      revealedFor.current = filledIds;
      setRevealed(notebookId ?? '');
    }
  }, [filledIds, fit]);

  // Not yet known which fields the notebook has: showing every value as foreign for a
  // frame and then re-sorting it under a label would be exactly the jump to avoid.
  if (!defs) return null;

  const canAdd = !readOnly && notebookId !== null;
  if (defs.length === 0 && foreign.length === 0 && !canAdd && !lead) return null;

  const wholeKey = notebookId ?? '';
  // "Until the person leaves it" has to be made true here: the workspace keeps this
  // component mounted from note to note, so the state outlived the visit, and a notebook
  // left and come back to was still shown whole. Reset during render, which is how React
  // has state follow a prop without a frame drawn from the stale value.
  if (revealed !== null && revealed !== wholeKey) setRevealed(null);
  const whole = wholeIn.includes(wholeKey) || revealed === wholeKey;
  // `fit` is how many of this component's own rows the limit leaves room for, or null
  // when the list fits or is too short to be worth limiting; the toggle is offered
  // whenever it is a number, so a list shown whole can be limited again.
  const drawn = fit === null || whole ? own : fit;
  const toggleWhole = () => {
    setRevealed(null);
    setWholeIn((ids) =>
      whole ? ids.filter((id) => id !== wholeKey) : [...ids.filter((id) => id !== wholeKey), wholeKey],
    );
  };

  let nextFilled = filled?.start ?? 0;
  return (
    <div className="note-fields" ref={gridRef}>
      {lead}
      {fields.map((def, i) => (
        <FieldRow
          key={def.id}
          def={def}
          value={values[def.id] ?? null}
          readOnly={readOnly}
          hidden={i >= drawn}
          filledAt={filled?.ids.has(def.id) ? nextFilled++ : undefined}
          onChange={(v) => onChange(def.id, v)}
        />
      ))}
      {foreign.map((v, i) => (
        <div
          key={v.fieldId}
          className="note-field note-field-foreign"
          data-type={v.type}
          hidden={fields.length + i >= drawn}
        >
          <span className="note-field-glyph" aria-hidden="true">
            <FieldTypeIcon type={v.type} />
          </span>
          <span className="note-field-label" title={`${v.name} from ${v.notebook}`}>
            {v.name}
            <span className="note-field-origin">from {v.notebook}</span>
          </span>
          <span className="note-field-value">{formatFieldValue(v.type, v.value, v.scale, v.currency, v.style)}</span>
          <span className="note-field-side">
            {!readOnly && (
              <Button variant="quiet" size="small" onClick={() => onChange(v.fieldId, null)}>
                Clear
              </Button>
            )}
          </span>
        </div>
      ))}
      {/*
          The last row of the list, in the list's own columns.

          At rest: a plus where a row's glyph goes, "Add field" where its name goes, the
          limit's toggle where its value goes, and "Manage fields" in the side slot where a
          value's own action (Open, Call) goes, the way Notion ends a page's properties
          with "Add a property" in the property column. It used to be a dashed chip and a
          green link on a line of their own, two more costumes in a block that already had
          too many. While a field is being added the same four cells hold the form.
      */}
      {(canAdd || fit !== null) && (
        <div className="note-fields-foot">
          {canAdd && adding ? (
            <AddFieldRow
              onAdd={async (input) => {
                await onAddField(input);
                setRevealed(wholeKey);
              }}
              onDone={() => setAdding(false)}
            />
          ) : (
            <>
              <span className="note-field-glyph" aria-hidden="true">
                {canAdd && <PlusRowIcon />}
              </span>
              {canAdd ? (
                <button
                  type="button"
                  className="note-field-add-hint"
                  onClick={() => setAdding(true)}
                >
                  Add field
                </button>
              ) : (
                <span />
              )}
              {/*
                  One cell across the value and side columns, not a value cell and a side
                  cell. A grid column is as wide as its widest cell in any row, and "Manage
                  fields" in the side column widened that column for every row, on a phone
                  by enough to stack the tags one per line. A cell that spans the value
                  column's flexible track adds nothing to the side track's width, and the
                  link still sits hard right, where a value's own action would.
              */}
              <span className="note-fields-foot-rest">
                {/*
                    A raw button, not `Button`, on purpose and not as a pattern. This
                    row is drawn in the list's own words: "Add field" as a name, this as
                    a value, pulled left by its padding so its letters sit on the
                    column's edge like the value above. `.btn` has its own box, size and
                    hover border, and one of the row's controls in it would be the two
                    costumes this foot was rewritten to lose. A control elsewhere should
                    be a `Button`.

                    It counts what it would show rather than naming the total ("3 more",
                    not "Show all 13"), so the label says how much of the record is out
                    of sight, which is the thing a limit must not leave anyone guessing.
                    A number, a word and a chevron, with the sentence in the name a
                    screen reader gets: it shares its line with "Manage fields", and on
                    a phone there is room for about this much before that link wraps.
                */}
                {fit !== null && (
                  <button
                    type="button"
                    className="note-fields-more"
                    aria-expanded={whole}
                    aria-label={whole ? 'Show fewer fields' : `Show ${own - fit} more fields`}
                    onClick={toggleWhole}
                  >
                    {whole ? 'Fewer' : `${own - fit} more`}
                    <CountChevronIcon />
                  </button>
                )}
                {canAdd && manage}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * How many of the list's own rows (the fields, not the rows passed as `lead`) fit the
 * limit, or null when the list is drawn whole. `own` is how many it has, null while
 * there is no list to measure. `values` is what the rows hold, read only for its
 * identity: the workspace keeps this component mounted from one note to the next, and
 * two notes of one notebook have the same rows at different heights (tags that wrap, a
 * longer multi-select). Without it the next note was painted with the last one's cut
 * and corrected a frame later, by a row. Typing in the body leaves the object alone.
 *
 * Measured, not counted: a row is as tall as what it holds (tags wrap, so does a
 * multi-select) and the rows above the fields are someone else's to draw. Every row is
 * laid out for the reading, the hidden ones included, by a class the stylesheet answers
 * (`.measuring`), put on and taken off inside one synchronous pass so nothing is painted
 * in between. The first reading is in a layout effect for the same reason: the list
 * never appears whole and then shortens.
 *
 * After that the list is read again when it or the column changes size, which covers a
 * window resized, a value that wrapped and a tag added, and when focus leaves a row,
 * since a cut held back for the row being edited can settle then.
 *
 * A change of size never moves the cut up while something is being typed in, wherever
 * in the note that is. The Android app's keyboard shrinks the column, and it
 * opens for the body as it does for a field: with the room read fresh, tapping into the
 * body of a note with a long list took several rows off the list and moved the line
 * just tapped up the screen, and closing the keyboard moved it back. The cut waits for
 * the typing to end, as it does for a field's own row, and is read again when focus
 * leaves. A reading for a changed list is not held (`fresh`): that cut is the first of
 * its kind, not one moving under a caret. A reading for changed values is (`edit`),
 * because a keystroke in a field changes them: read fresh, the first character typed
 * with the keyboard up took the rows the resize had just been stopped from taking. A
 * new note changes the values too, and is read at once all the same, since nothing is
 * being typed in as it arrives.
 *
 * And with nothing being typed, a change of size moves the cut up only once the size
 * has settled (`CLAMP_SETTLE_MS`), where it moves it down at once. Focus leaving is
 * usually the keyboard starting to close, with the column still at its shortest.
 *
 * On the next frame rather than in the observer's own callback: a reading there
 * changes the size being observed, and the browser reports that as a ResizeObserver
 * loop error, which this app's error reporting would then send home.
 */
function useRowsThatFit(
  own: number | null,
  values: unknown,
): [RefObject<HTMLDivElement | null>, number | null] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<number | null>(null);
  const ownRef = useRef(own);
  ownRef.current = own;
  // How many rows, the lead's included, the last reading left drawn.
  const keptRef = useRef(0);
  const settleRef = useRef(0);

  const measure = useCallback((reading: 'fresh' | 'edit' | 'settling' | 'settled' = 'fresh') => {
    window.clearTimeout(settleRef.current);
    const grid = ref.current;
    const count = ownRef.current;
    if (!grid || count === null) return;
    // The note's column is what scrolls, so its height is the room there is. Anywhere
    // else the list might be drawn, the window is.
    const column = grid.closest('.workspace-main');
    const room = column?.clientHeight ?? window.innerHeight;
    grid.classList.add('measuring');
    const top = grid.getBoundingClientRect().top;
    const rows = Array.from(grid.querySelectorAll(':scope > .note-field'));
    const bottoms = rows.map((row) => {
      // A row has no box of its own (`display: contents`): it ends where its tallest
      // cell does.
      let bottom = 0;
      for (const cell of row.children) bottom = Math.max(bottom, cell.getBoundingClientRect().bottom - top);
      return bottom;
    });
    grid.classList.remove('measuring');
    // The row being edited is never cut: see `floor` on `rowsThatFit`.
    const active = document.activeElement;
    const focused = rows.findIndex((row) => row.contains(active));
    // Typed in, and in this note: the sidebar's search box is neither the note nor
    // near it, and nobody types into a checkbox. Without the scope a desktop window
    // dragged shorter kept its long list for as long as the search box had focus.
    const typing =
      active instanceof HTMLElement &&
      (column ?? grid).contains(active) &&
      (active.isContentEditable || active.matches('textarea, select, input:not([type=checkbox], [type=radio])'));
    const floor = Math.max(focused + 1, reading !== 'fresh' && typing ? keptRef.current : 0);
    // Asked at each reading, not followed: every reading already comes from a change of
    // size, which is the only way the answer changes short of plugging in a mouse.
    const thumbs = window.matchMedia?.(THUMB_ROWS_QUERY).matches === true;
    const kept = rowsThatFit(bottoms, room * (thumbs ? CLAMP_SHARE_PHONE : CLAMP_SHARE), floor);
    if (reading === 'settling' && (kept ?? bottoms.length) < keptRef.current) {
      settleRef.current = window.setTimeout(() => measure('settled'), CLAMP_SETTLE_MS);
      return;
    }
    keptRef.current = kept ?? bottoms.length;
    // The rows before this component's own are the lead's, and are always drawn.
    setFit(kept === null ? null : Math.max(0, kept - (bottoms.length - count)));
  }, []);

  useLayoutEffect(() => measure(), [measure, own]);
  useLayoutEffect(() => measure('edit'), [measure, values]);

  useEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure('settling'));
    };
    const observer = new ResizeObserver(soon);
    observer.observe(grid);
    const column = grid.closest('.workspace-main');
    if (column) observer.observe(column);
    // On the column where there is one: the body's focus is what a held cut waits on
    // as often as a field's.
    const within = column ?? grid;
    within.addEventListener('focusout', soon);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settleRef.current);
      observer.disconnect();
      within.removeEventListener('focusout', soon);
    };
    // `own === null` is the list not being mounted yet: observe once it is.
  }, [measure, own === null]);

  return [ref, fit];
}

interface FieldRowProps {
  def: FieldDef;
  value: FieldValue | null;
  readOnly: boolean;
  /** This row's place among what an Auto-fill press just wrote, if it wrote this. */
  filledAt?: number | undefined;
  /** Past the limit's cut: mounted, so what it holds is kept, and not drawn. */
  hidden?: boolean;
  onChange: (value: FieldValue | null) => void;
}

/**
 * Whether `typing` is a way of writing `value` in a field of this type: the same text but
 * for the spaces around it, or, for a number, the same number ("12.0" and "141.80" are
 * 12 and 141.8, which is what the draft holds once a save has answered).
 */
function isTextOf(def: FieldDef, typing: string, value: FieldValue | null): boolean {
  const trimmed = typing.trim();
  const stored = value === null ? '' : String(value).trim();
  if (trimmed === stored) return true;
  return def.type === 'number' && trimmed !== '' && stored !== '' && Number(trimmed) === Number(stored);
}

function FieldRow({ def, value, readOnly, filledAt, hidden = false, onChange }: FieldRowProps) {
  /*
     The text in a typed input while it has focus, kept here and not in the draft.

     A value is stored without the spaces around it, so "Ada " and "Ada" are one value,
     and the draft holds the stored one. It used to hold the text as typed: the save that
     goes out in the pause after a word sent "Ada ", the answer came back "Ada", the
     editor took the answer, and the space went from under the caret, so the next word
     joined the last ("AdaLovelace"). Trimming what the input shows would make a space
     impossible to type at all. So the input shows this copy, the draft gets its trimmed
     form, and nothing past this component ever sees the spaces: not the patch, not the
     autosave, not the answer to a save. Leaving the field lets the stored form back.

     An amount uses the same copy to keep its cents from being padded under the cursor;
     see the `number` case below.
  */
  const [typing, setTyping] = useState<string | null>(null);
  const id = `field-${def.id}`;
  const text = value === null ? '' : String(value);
  /*
     The copy stands only while it is still a way of writing the draft's value. When the
     value changes from somewhere else (Auto-fill, another device's save, a table cell)
     while the caret is still here, the copy is out of date and the value shows instead.
     Judged while rendering and not cleared in an effect: there is no frame in which the
     old text is drawn over the new value.
  */
  const liveText = typing !== null && isTextOf(def, typing, value) ? typing : null;
  const setText = (next: string) => onChange(next === '' ? null : next);
  /** A keystroke in a typed input: the copy takes it whole, the draft its stored form. */
  const onType = (raw: string, shown: string) => {
    setTyping(raw);
    // Only the spaces around it changed: the same value, so not an edit, and the head
    // does not say "Unsaved" for it.
    if (raw.trim() !== shown.trim()) setText(raw.trim());
  };
  const common = {
    id,
    className: 'note-field-input',
    disabled: readOnly,
    onBlur: () => setTyping(null),
  };
  /** The props of an input whose text is typed: what it shows, and what a keystroke does. */
  const typedInput = (atRest: string = text) => {
    const shown = liveText ?? atRest;
    return { value: shown, onChange: (e: { target: { value: string } }) => onType(e.target.value, shown) };
  };

  /*
     "Empty" for a value that has none, as Notion writes it.

     The control is drawn with no border or fill at rest, so an empty text input is an
     empty patch of screen, and a field with no value would read as a rendering failure
     rather than as a blank. The word says what the blank is, and tells filled from
     unfilled at a glance, which with thirty rows is the first thing anyone wants.

     Only for the inputs that would otherwise render nothing. A checkbox and a date input
     draw their own empty state, and a select's is its first option: `placeholder` on a
     `<select>` is not a thing at all, which is why this is spread rather than folded
     into `common`.
  */
  const blank = { placeholder: 'Empty' };

  let control: ReactNode;
  let side: ReactNode = null;
  switch (def.type) {
    case 'number':
      if (isRatingField(def)) {
        // A rating is picked rather than typed, so it goes where the other picked
        // controls live and the table's cells get it for nothing.
        control = (
          <FieldCellInput id={id} def={def} value={value} readOnly={readOnly} onChange={onChange} />
        );
        break;
      }
      /*
         Not `type="number"`. A number input reports "" for any value that is not yet a
         valid float ("12.", "-", "12.5e") and `setText` maps "" to null, which the
         draft treats as a clear. Autosave then deletes the stored amount while the user
         is still typing the decimal. `buildNotePatch` is written to *hold* "12." until it
         is a number; that only works if the string actually reaches the draft.

         `inputMode="decimal"` still brings up the numeric keypad on a phone, and a year
         takes `numeric`, the keypad without the point it cannot hold. The property list
         also has no use for spinner buttons, which is the other thing `type="number"`
         would have drawn.
      */
      control = (
        <input
          {...common}
          {...blank}
          type="text"
          inputMode={isYearField(def) ? 'numeric' : 'decimal'}
          {...typedInput()}
        />
      );
      // An amount wears its currency's symbol before the digits, the way a price is
      // written, so the row reads as money without the input having to format what is
      // being typed. The input itself stays the plain number.
      if (isCurrencyField(def) && def.currency) {
        /*
           Written to the currency's cents at rest (`141.80`, not the `141.8` a stored
           number prints as) but exactly as typed while it has focus. Padding as the
           person types would turn "141.8" into "141.80" under the cursor, between the 8
           and the 5 they were about to press. So focus takes a copy of the text shown,
           typing edits that copy, and blur lets the padded form back.
        */
        const amount = typedInput(value === null ? '' : amountText(value, def.currency));
        control = (
          <input
            {...common}
            {...blank}
            type="text"
            inputMode="decimal"
            {...amount}
            onFocus={() => setTyping(amount.value)}
          />
        );
        control = (
          <span className="note-field-money">
            <span className="note-field-affix" aria-hidden="true">
              {currencySymbol(def.currency)}
            </span>
            {control}
          </span>
        );
      }
      break;
    case 'date':
      control = (
        <input {...common} type="date" value={text} onChange={(e) => setText(e.target.value)} />
      );
      break;
    case 'checkbox':
    case 'select':
    case 'multiselect':
      // Shared with the table's cells, retired-option rule included; see `FieldCellInput`.
      control = (
        <FieldCellInput id={id} def={def} value={value} readOnly={readOnly} onChange={onChange} />
      );
      break;
    case 'url':
      control = (
        <input {...common} {...blank} type="url" {...typedInput()} />
      );
      if (/^https?:\/\//.test(text)) {
        side = (
          <a className="note-field-act" href={text} target="_blank" rel="noopener noreferrer">
            Open
          </a>
        );
      }
      break;
    case 'email':
      control = (
        <input {...common} {...blank} type="email" {...typedInput()} />
      );
      if (text.includes('@')) {
        side = (
          <a className="note-field-act" href={`mailto:${text}`}>
            Email
          </a>
        );
      }
      break;
    case 'phone':
      control = (
        <input {...common} {...blank} type="tel" {...typedInput()} />
      );
      if (text) {
        side = (
          <a className="note-field-act" href={`tel:${text.replace(/[^\d+]/g, '')}`}>
            Call
          </a>
        );
      }
      break;
    case 'text':
      control = (
        <input {...common} {...blank} type="text" {...typedInput()} />
      );
      break;
  }

  return (
    <div
      className={filledAt === undefined ? 'note-field' : 'note-field filled'}
      data-type={def.type}
      style={filledStyle(filledAt)}
      hidden={hidden}
    >
      <span className="note-field-glyph" aria-hidden="true">
        <FieldTypeIcon type={def.type} rating={isRatingField(def)} currency={isCurrencyField(def)} year={isYearField(def)} />
      </span>
      {/* The title carries the whole name for one the fixed name column has to cut. */}
      <label className="note-field-label" htmlFor={id} title={def.name}>
        {def.name}
      </label>
      {control}
      <span className="note-field-side">{side}</span>
    </div>
  );
}

interface AddFieldRowProps {
  onAdd: (input: { name: string; type: FieldType; options: string[] }) => Promise<void>;
  /** Called once the field is added or the form is dismissed. */
  onDone: () => void;
}

/**
 * The add-field form, as a row of the list: the cells of the foot while a field is being
 * added.
 *
 * The type's glyph where a row's glyph goes (it changes as the type is chosen, so the
 * row previews itself), the name where a name goes, the type and, for a select, its
 * options where the value goes, and Add and Cancel in the side slot. It used to be a run
 * of controls dropped into the list, with the name boxed because it had focus and the
 * options bare because they did not: the quiet-at-rest rule applied per control inside a
 * form where every control is being edited. Here the stylesheet boxes all of them while
 * the row is open, since it is one edit, not three.
 *
 * The name is checked here before it is sent, so a reserved name is refused with the
 * same words the server would use, without the round trip.
 */
function AddFieldRow({ onAdd, onDone }: AddFieldRowProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const [options, setOptions] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setName('');
    setType('text');
    setOptions('');
    setError(null);
    onDone();
  }

  async function submit() {
    const parsed = fieldNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Give the field a name');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onAdd({
        name: parsed.data,
        type,
        options:
          fieldHasOptions(type)
            ? options
                .split(',')
                .map((o) => o.trim())
                .filter((o) => o.length > 0)
            : [],
      });
      reset();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
    if (e.key === 'Escape') reset();
  };

  return (
    <>
      <span className="note-field-glyph" aria-hidden="true">
        <FieldTypeIcon type={type} />
      </span>
      <input
        className="note-field-input"
        placeholder="Field name"
        aria-label="Field name"
        value={name}
        autoFocus
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <span className="note-field-add-value">
        <select
          className="note-notebook"
          aria-label="Field type"
          value={type}
          disabled={busy}
          onChange={(e) => setType(e.target.value as FieldType)}
        >
          {FIELD_TYPES.map((t) => (
            <option key={t} value={t}>
              {FIELD_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        {fieldHasOptions(type) && (
          <input
            className="note-field-input"
            placeholder="Options, separated by commas"
            aria-label="Options"
            value={options}
            disabled={busy}
            onChange={(e) => setOptions(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
      </span>
      {/* In the side slot on a desktop; a phone moves the pair to a line of their own, so
          two buttons do not widen the side column under every row while the form is open. */}
      <span className="note-field-side note-field-add-actions">
        <Button variant="primary" size="small" disabled={busy || !name.trim()} onClick={() => void submit()}>
          Add
        </Button>
        <Button variant="quiet" size="small" disabled={busy} onClick={reset}>
          Cancel
        </Button>
      </span>
      {error && <span className="note-field-error bad small">{error}</span>}
    </>
  );
}
