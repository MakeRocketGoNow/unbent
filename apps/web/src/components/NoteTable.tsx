import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { Link } from '@tanstack/react-router';
import type { FieldDef, FieldValue, NoteSummary } from '@unbent/shared';
import { FieldCellInput } from './FieldCellInput.js';
import { totalable, type NoteColumn } from './note-columns.js';
import { columnSortState, type SortSearch, type SortTarget } from './sort-options.js';
import { formatFieldValue } from './format-field.js';
import { formatWhen } from './format-when.js';
import { SortDirectionIcon } from './icons.js';
import { loadMoreLabel } from './load-more.js';
import { useAutoLoad } from './useAutoLoad.js';
import type { TagColorOf } from './use-tag-colors.js';
import { useNotePress } from './use-note-press.js';

interface NoteTableProps {
  notes: NoteSummary[];
  columns: NoteColumn[];
  /** The URL's ordering, which is what the headers show and what a click changes. */
  search: SortSearch;
  /**
   * The rows are a search's matches, in order of relevance: the headers show no order and
   * take no clicks, since a column order over the best fifty matches could leave out the
   * very rows it promises first. The table's own order is back when the search ends.
   */
  ranked?: boolean;
  /**
   * Why a row matched, beside its name, when nothing else on the row says: a search
   * that found the word in one of the note's files. Keyed by note id.
   */
  hints?: ReadonlyMap<string, string> | undefined;
  /** Each tag's colour, so the tags column agrees with the list rows and the note's head. */
  tagColor?: TagColorOf | undefined;
  /**
   * A note is already open beside the table, so a row opens its note in that one's place
   * in the history rather than on top of it.
   *
   * The table is the page and the note a panel over it: reading down five rows used to
   * leave five notes between the last one and the table, and Back walked every one of
   * them before the table was whole again. Replaced, the history holds the table and
   * the note on show, so Back from any note is the table, which is also what the note's
   * ✕ does. The cost is that Back no longer steps to the note looked at before this
   * one; its row is still on screen, a click away, which is the trade a mail client's
   * reading pane makes. Not for the plain list, where the note is the page and there is
   * no wider list behind it to get back to.
   */
  inPlace?: boolean;
  /** The notebook the rows belong to, which names the table. */
  notebook: string;
  /** Live notes in the notebook, for the table's row count; null until known. */
  total: number | null;
  /** The rows on screen are the previous scope's; see `stale` in `NotesLayout`. */
  busy: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onSort: (target: SortTarget) => void;
  /** The arrow keys, shared with the list; see `useListKeys`. */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  tableRef: RefObject<HTMLDivElement | null>;
  /** What to say when there are no rows, or nothing while the first page loads. */
  empty: ReactNode;
  /**
   * A cell was edited. Only the single-choice types edit in place: a checkbox, a select;
   * the rest open the note. Absent, every cell is read-only.
   */
  onEdit?: ((noteId: string, def: FieldDef, value: FieldValue | null) => void) | undefined;
  /**
   * The list's selection, drawn as a first column of checkboxes with a select-all in the
   * header. Absent, the table has no such column.
   */
  selection?: TableSelection | undefined;
  /**
   * The footer's sums, by field id, and what its first cell calls them. Absent, or with no
   * sum for any column on screen, the table has no footer. A column only gets one when
   * `totalable` says it can; see `NotesLayout` for which rows a sum is over.
   */
  totals?: TableTotals | undefined;
  /**
   * The table is a phone's whole screen, and a note opened from it takes its place:
   * what `NoteListItem` and `NoteCard` call `replacedByNote`, and the rest of what a
   * phone changes, under one prop so that a caller says it once.
   *
   * Four things follow here, and the stylesheet's phone rules are the rest. No column of
   * checkboxes: it is a ninth of the width on every row, for something a resting finger
   * already does (see "Selecting several" below). A row does not keep focus when its
   * note opens, since the table is gone by then and the note should open ready to write
   * in, as it does from the list. `inPlace` is not honoured, for the same reason: there
   * is no row beside the note to open the next one from. And `onEdit` is not either: a
   * select under a thumb that is scrolling sideways is a value changed by accident.
   */
  phone?: boolean;
}

export interface TableTotals {
  /** "Total", or what the rows are when they are not the whole list ("Total of top 50"). */
  label: string;
  sums: ReadonlyMap<string, number>;
}

export interface TableSelection {
  has: (id: string) => boolean;
  /** Whether any row is selected. */
  active: boolean;
  /** Every loaded row is selected, which is when the header's box is checked. */
  all: boolean;
  onPick: (id: string, opts: { range: boolean }) => void;
  onSelectAll: () => void;
  onClear: () => void;
}

/**
 * The note list drawn as a table: one row per note, one column per field.
 *
 * The same rows, filters, sort and pages as the sidebar's list, drawn so that a field can
 * be read down a column rather than one note at a time, which is the whole point of a
 * notebook having fields. The headers sort; the URL is the sort state, so a header only
 * reports what it reads there and asks the caller to write the next one.
 *
 * The name is a real link, the way a sidebar entry is, so middle-click and copy-link
 * work; the rest of the row opens the note too, by pressing that link, because a row
 * whose only live pixels were its first word would feel broken. Cells the row's link would
 * swallow (a control, another link) are left to themselves.
 *
 * A hand-written `<table>` rather than a table library, for now. Everything a library
 * would own here is small: the sort is URL state fed to the server, the pages come from
 * the query, the pinned column is one CSS rule. `note-columns.ts` is the seam if that
 * changes.
 *
 * Selecting several is the table's own shape rather than the sidebar's: a column of
 * checkboxes, always there, with the header's box selecting or clearing every loaded row:
 * Gmail's table, and every spreadsheet's. A table is wide enough to spend a column on
 * it, where the sidebar's rows were not. The modifier clicks still work on a row, for
 * the hand that has learnt them in the list, and a checkbox takes Shift for a range.
 * A finger selects as it does in the list, at every width: resting on a row picks it,
 * and while anything is picked a tap toggles a row rather than opening it
 * (`useNotePress`). On a phone that is the only way, since the column is not drawn there
 * (see `phone`); the picked rows carry the wash and the bar down their left edge.
 *
 * Not drawn there even while rows are picked, which is when the list shows a box on
 * every row. The list's box is laid over the row's corner and moves nothing but the
 * end of a title. Here it would be a column arriving under the finger that has just
 * picked the first row, pushing the name and every field a column's width sideways,
 * and leaving again with the last row unpicked. The row says it is picked to a screen
 * reader (`aria-selected`), and Space on its link toggles it.
 */
export function NoteTable({
  notes,
  columns,
  search,
  ranked = false,
  hints,
  tagColor,
  inPlace = false,
  notebook,
  total,
  busy,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onSort,
  onKeyDown,
  tableRef,
  empty,
  onEdit,
  selection,
  totals,
  phone = false,
}: NoteTableProps) {
  const footed = totals && notes.length > 0 && columns.some((c) => totalable(c) && totals.sums.has(c.id));
  /** The column of checkboxes is drawn; the selection itself may be there without it. */
  const checks = selection !== undefined && !phone;
  // What a phone does not honour; see `phone`.
  const editable = phone ? undefined : onEdit;
  const replaces = inPlace && !phone;
  const span = columns.length + (checks ? 1 : 0);
  const autoLoad = useAutoLoad({
    enabled: hasNextPage && !isFetchingNextPage,
    loaded: notes.length,
    onLoad: onLoadMore,
  });
  return (
    <div
      className="note-table-wrap"
      ref={tableRef}
      aria-busy={busy || undefined}
      onKeyDown={onKeyDown}
    >
      <table
        // `selectable` is the column of checkboxes, which moves the pin (see the stylesheet).
        className={checks ? 'note-table selectable' : 'note-table'}
        aria-label={ranked ? `Matches in ${notebook}` : `Notes in ${notebook}`}
        aria-rowcount={total ?? undefined}
        aria-multiselectable={selection ? true : undefined}
      >
        <thead>
          <tr>
            {checks && (
              <th scope="col" className="note-table-check">
                <input
                  type="checkbox"
                  aria-label={selection.all ? 'Clear selection' : 'Select all loaded notes'}
                  checked={selection.all && notes.length > 0}
                  disabled={notes.length === 0}
                  ref={(el) => {
                    // Some but not all: the header shows the half state a spreadsheet does.
                    if (el) el.indeterminate = selection.active && !selection.all;
                  }}
                  onChange={() => (selection.all ? selection.onClear() : selection.onSelectAll())}
                />
              </th>
            )}
            {columns.map((col) => {
              const state = col.sortTarget && !ranked ? columnSortState(col.sortTarget, search) : null;
              const target = col.sortTarget;
              return (
                <th
                  key={col.id}
                  scope="col"
                  data-align={col.align}
                  aria-sort={state === 'asc' ? 'ascending' : state === 'desc' ? 'descending' : undefined}
                >
                  {target ? (
                    <button
                      type="button"
                      className="note-th-sort"
                      // The direction is in the name, since the arrow is the only other
                      // place it shows and an arrow is not read aloud.
                      aria-label={`Sort by ${col.label}${state ? `, ${state === 'asc' ? 'ascending' : 'descending'}` : ''}`}
                      // Disabled rather than withdrawn, so the header row keeps its shape
                      // as a search starts and ends (see `ranked`).
                      disabled={ranked}
                      data-tip={ranked ? 'Matches are in order of relevance' : undefined}
                      aria-description={ranked ? 'Matches are in order of relevance' : undefined}
                      onClick={() => onSort(target)}
                    >
                      {col.label}
                      {state && <SortDirectionIcon direction={state} />}
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {notes.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              columns={columns}
              onEdit={editable}
              selection={selection}
              checks={checks}
              hint={hints?.get(note.id)}
              tagColor={tagColor}
              inPlace={replaces}
              keepFocus={!phone}
            />
          ))}

          {hasNextPage && (
            <tr>
              <td colSpan={span} className="note-table-more">
                <button
                  ref={autoLoad}
                  type="button"
                  className="load-more"
                  disabled={isFetchingNextPage}
                  onClick={onLoadMore}
                >
                  {loadMoreLabel(notes.length, total, isFetchingNextPage)}
                </button>
              </td>
            </tr>
          )}

          {notes.length === 0 && empty && (
            <tr>
              <td colSpan={span} className="muted small empty">
                {empty}
              </td>
            </tr>
          )}
        </tbody>

        {/*
            The sums, under the rows. A `<tfoot>` pinned to the bottom of the scroller, as
            the heading row is to its top, so a long notebook's total stays in view while
            its rows scroll; when the rows are fewer than the room, it simply follows the
            last of them. Over every matching note rather than the loaded pages (see
            `totals`), which is why it can sit below a Load more without lying.
        */}
        {footed && (
          <tfoot>
            <tr>
              {checks && <td className="note-table-check" />}
              {columns.map((col) => (
                <td key={col.id} data-align={col.align} className={col.kind === 'name' ? 'note-table-total-label' : undefined}>
                  {col.kind === 'name'
                    ? totals.label
                    : totalable(col) && totals.sums.has(col.id)
                      ? formatFieldValue('number', totals.sums.get(col.id)!, null, col.def.currency)
                      : null}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

interface NoteRowProps {
  note: NoteSummary;
  columns: NoteColumn[];
  onEdit: NoteTableProps['onEdit'];
  selection: TableSelection | undefined;
  /** The row starts with a checkbox; see `checks` in `NoteTable`. */
  checks: boolean;
  hint: string | undefined;
  tagColor: TagColorOf | undefined;
  inPlace: boolean;
  /** The table is still on screen once the note is open; see `phone`. */
  keepFocus: boolean;
}

/**
 * One note's row.
 *
 * A component of its own so that each row can hold the press the list's rows hold
 * (`useNotePress`): the modifier clicks, Space, and a finger's long press. The pointer
 * half is on the row and the click half on the name's link. A finger rests wherever it
 * lands, which in a table is more often a field's cell than the name, so the row is what
 * times the press; and every way of opening a row ends in a click on its link (below),
 * so the link is the one place that decides whether a click opens, picks or was the end
 * of a long press.
 */
function NoteRow({ note, columns, onEdit, selection, checks, hint, tagColor, inPlace, keepFocus }: NoteRowProps) {
  const picked = selection?.has(note.id) ?? false;
  const { onClick, onKeyDown, ...pointer } = useNotePress(
    selection && {
      selected: picked,
      active: selection.active,
      onPick: (opts) => selection.onPick(note.id, opts),
    },
  );
  return (
    <tr
      className={picked ? 'note-row selected' : 'note-row'}
      aria-selected={selection ? picked : undefined}
      // Like a sidebar entry: a click here is browsing, and the editor stands
      // down so the arrows keep working. Read by `useListKeys`' pointerdown.
      {...(keepFocus ? { 'data-keep-focus': '' } : {})}
      {...pointer}
      // Not from a control in a cell (the row's checkbox, a field's select). Its own
      // click follows the finger lifting, and the row never sees that click to swallow
      // it: a checkbox held for the press's half second was picked by the press and
      // unpicked by its click, and a held select picked the row and then opened.
      onPointerDown={(e) => {
        if (e.target instanceof Element && e.target.closest('input, select, button, label')) return;
        pointer.onPointerDown(e);
      }}
      onClick={(e) => {
        if (!(e.target instanceof Element)) return;
        // A control in a cell, or the name link itself, handles its own click.
        if (e.target.closest('a, button, input, select, label')) return;
        // The list's keys, on the row's whole width.
        if (selection && (e.metaKey || e.ctrlKey || e.shiftKey)) {
          e.preventDefault();
          selection.onPick(note.id, { range: e.shiftKey });
          return;
        }
        const link = e.currentTarget.querySelector<HTMLAnchorElement>('.note-row-link');
        // Not focused where the table is about to be replaced by the note: the focus
        // would be on a link nobody can see, and its ring is the first thing drawn on
        // the way back.
        if (keepFocus) link?.focus();
        link?.click();
      }}
    >
      {checks && selection && (
        <td className="note-table-check">
          <input
            type="checkbox"
            checked={picked}
            aria-label={`Select ${note.title || 'Untitled'}`}
            onChange={() => undefined}
            onClick={(e) => selection.onPick(note.id, { range: e.shiftKey })}
          />
        </td>
      )}
      {columns.map((col) => (
        <td key={col.id} data-align={col.align}>
          {col.kind === 'name' ? (
            <Link
              to="/notes/$noteId"
              params={{ noteId: note.id }}
              // The filters ride along, as they do from a sidebar entry.
              search={(prev) => prev}
              replace={inPlace}
              className="note-row-link"
              activeProps={{ className: 'note-row-link active' }}
              // The modifier clicks pick, as they do on a sidebar entry (see `NoteListItem`
              // for why they are taken from the link). Space picks too.
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              {hint ? (
                <>
                  <span className="note-row-title">{note.title || 'Untitled'}</span>
                  <span className="note-row-match">{hint}</span>
                </>
              ) : (
                note.title || 'Untitled'
              )}
            </Link>
          ) : (
            cell(col, note, onEdit, tagColor)
          )}
        </td>
      ))}
    </tr>
  );
}

/** What a cell shows, for every column but the name, which is the row's link (`NoteRow`). */
function cell(
  col: NoteColumn,
  note: NoteSummary,
  onEdit: NoteTableProps['onEdit'],
  tagColor: TagColorOf | undefined,
): ReactNode {
  switch (col.kind) {
    case 'name':
      // Drawn by the row, which holds the press its link takes part in.
      return null;
    case 'field': {
      const def = col.def!;
      const held = note.fields?.find((f) => f.fieldId === def.id);
      if (onEdit && (def.type === 'checkbox' || def.type === 'select')) {
        return (
          <FieldCellInput
            def={def}
            value={held?.value ?? null}
            label={`${def.name} for ${note.title || 'Untitled'}`}
            onChange={(value) => onEdit(note.id, def, value)}
          />
        );
      }
      // Blank, not "Empty": a table cell with nothing in it is legible on its own, and the
      // word is the property list's for a control that would otherwise draw nothing.
      return held ? formatFieldValue(def.type, held.value, def.scale, def.currency, def.style) : '';
    }
    case 'tags':
      // The list row's line of tags, each in its stored colour.
      return (
        <span className="note-tags">
          {note.tags.map((t) => (
            <span key={t} className="note-tag" data-color={tagColor?.(t) ?? undefined}>
              #{t}
            </span>
          ))}
        </span>
      );
    case 'updated':
      return formatWhen(note.updatedAt);
    case 'created':
      return formatWhen(note.createdAt);
  }
}
