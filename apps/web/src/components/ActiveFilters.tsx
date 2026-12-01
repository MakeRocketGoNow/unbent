import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { UNFILED, type FieldDef } from '@unbent/shared';
import { CloseIcon } from './icons.js';
import { rangeLabel } from './format-when.js';
import { fieldFilterLabel } from './field-filter.js';
import { writeTagFilter, writeFieldFilter } from '../routes/notes.js';
import { rememberedSort } from '../notebook-sort.js';
import { leavingView } from '../view-address.js';

interface ActiveFiltersProps {
  /**
   * The notebook, when this strip is the only thing reporting it.
   *
   * Omitted under the list header, where the heading already names the notebook: a chip
   * there repeated the title word for word on the line directly below it, and spent a whole
   * row of a phone screen doing it. Passed in the filter sheet, which claims to show
   * everything that is applied and so has to show this too; Android's sheet carries the
   * notebook chip for exactly that reason, while its app bar title does the naming.
   */
  notebook?: string | undefined;
  tags: string[];
  /** Custom-field filters as the URL carries them, named through `fieldDefs`. */
  fields?: string[];
  /** The selected notebook's definitions, for naming the field chips. */
  fieldDefs?: FieldDef[];
  from: string | undefined;
  to: string | undefined;
  /**
   * What follows the chips in the same row: the list's saved-view actions (`ViewActions`).
   * A row with only this still draws, since a list ordered but not filtered has no chips
   * and can still be saved as a view; a row with neither still draws nothing.
   */
  trailing?: ReactNode;
}

/**
 * What is narrowing the list, as chips that remove themselves.
 *
 * On a phone the controls are behind an icon, so without this the only sign that a list is
 * filtered would be a dot on that icon, enough to say *that* something is filtering, and
 * nothing about *what*. A count of 12 with no explanation is how an archive comes to look
 * like it has lost notes.
 *
 * Every chip carries its own ×, which is where this goes further than the Android app's
 * title: that names the filters but cannot remove them, so taking one off means remembering
 * which surface set it. Here the thing that says a filter is on is the thing that takes it
 * off.
 *
 * The order matches the sheet and the Android app: notebook, then tags in their selected
 * order, then the field filters, then the range. It is the order the controls appear in,
 * so the eye moving between the chips and the sheet is not re-sorting them.
 *
 * Renders nothing at all when it has nothing to report, so a caller can mount it without
 * first working out whether this particular combination leaves anything to say, which the
 * header does, now that the notebook alone is not enough to fill it.
 */
export function ActiveFilters({
  notebook,
  tags,
  fields = [],
  fieldDefs = [],
  from,
  to,
  trailing,
}: ActiveFiltersProps) {
  const navigate = useNavigate();
  const range = rangeLabel(from, to);

  const drop = (search: Record<string, unknown> | ((prev: Record<string, unknown>) => Record<string, unknown>)) =>
    void navigate({
      to: '/notes',
      search: (prev) => ({ ...prev, ...(typeof search === 'function' ? search(prev) : search) }),
    });

  // An empty strip is a gap above the notes with nothing in it.
  if (!notebook && tags.length === 0 && fields.length === 0 && !range && !trailing) return null;

  return (
    <div className="filter-chips">
      {notebook && (
        <button
          type="button"
          className="filter-chip"
          // The notebook's own name, not "Notebook: X". A chip has room for one of them,
          // and the value is the half that says what is on screen.
          aria-label={`Remove notebook filter: ${notebook === UNFILED ? 'Inbox' : notebook}`}
          /*
           * Drops the tags with it, the same rule the notebook select follows: tags cross
           * notebook boundaries, so leaving one selected here routinely yields an empty list
           * with no visible cause. The field filters too: they belong to this notebook.
           * The list opens in the order All notes was last left in, as the drawer's link
           * to it would, and out of any saved view, which belonged to the notebook, with
           * the view's date range (`leavingView`).
           */
          onClick={() =>
            drop((prev) => ({
              notebook: undefined,
              tag: undefined,
              field: undefined,
              ...leavingView(prev),
              ...rememberedSort(undefined),
            }))
          }
        >
          <ChipLabel text={notebook === UNFILED ? 'Inbox' : notebook} />
          <CloseIcon />
        </button>
      )}

      {tags.map((name) => (
        <button
          key={name}
          type="button"
          className="filter-chip"
          aria-label={`Remove tag filter: ${name}`}
          onClick={() => drop({ tag: writeTagFilter(tags.filter((t) => t !== name)) })}
        >
          <ChipLabel text={`#${name}`} />
          <CloseIcon />
        </button>
      ))}

      {fields.map((raw) => {
        const label = fieldFilterLabel(raw, fieldDefs);
        return (
          <button
            key={raw}
            type="button"
            className="filter-chip"
            aria-label={`Remove field filter: ${label}`}
            onClick={() => drop({ field: writeFieldFilter(fields.filter((f) => f !== raw)) })}
          >
            <ChipLabel text={label} />
            <CloseIcon />
          </button>
        );
      })}

      {range && (
        <button
          type="button"
          className="filter-chip"
          // One chip for the range rather than one per end: "since March" and "until June"
          // are one question, and removing half of it is not something anyone asks for.
          aria-label={`Remove date filter: ${range}`}
          onClick={() => drop({ from: undefined, to: undefined })}
        >
          <ChipLabel text={range} />
          <CloseIcon />
        </button>
      )}

      {trailing}
    </div>
  );
}

/**
 * A chip's words, in an element of their own so that they, and not the ×, are what
 * yields to a narrow row. As a bare text node beside the icon the words were an anonymous
 * flex item, which can neither shrink below its text nor take an ellipsis, so a long value
 * (a URL, a merchant's full name) ran past the chip's edge and took the × with it. The
 * `title` is for the ellipsis, the one place `title` stays (see AGENTS.md, Tooltips).
 */
export function ChipLabel({ text }: { text: string }) {
  return (
    <span className="filter-chip-label" title={text}>
      {text}
    </span>
  );
}
