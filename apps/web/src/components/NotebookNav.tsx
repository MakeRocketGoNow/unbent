import { Fragment, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { sameName, UNFILED, type NotebookView } from '@unbent/shared';
import {
  NotesRowIcon,
  InboxRowIcon,
  NotebookGlyph,
  PlusRowIcon,
  TagIcon,
  TrashRowIcon,
  SettingsRowIcon,
  ViewRowIcon,
} from './icons.js';
import type { TagCount } from './TagPicker.js';
import { Collapse, COLLAPSE_MS } from './Collapse.js';
import { RollingCount } from './RollingCount.js';
import { usePersistentState } from '../usePersistentState.js';
import { prefersReducedMotion } from '../useMediaQuery.js';
import { rememberedSort } from '../notebook-sort.js';
import { leavingView, viewSearch } from '../view-address.js';

/**
 * How many tags the section lists before offering the rest.
 *
 * An archive imported from Evernote can carry hundreds. The section is a list of places,
 * and the places anyone goes are the well-used ones, which is the order the API returns
 * them in; the rest are one row away rather than a scroll of the whole navigation.
 */
const TAG_CAP = 25;

/**
 * The order of the full tag list: by name, without case, as the notebooks are listed.
 *
 * The capped list and the full one answer different questions. The first 25 by use are
 * the tags someone works in every day, and use is the order that puts them first. The
 * full list is an index ("I have a tag called something like this") and past the
 * well-used head, an order by count is a long tail of ones and twos in no order a person
 * can scan. Evernote lists every tag by name for this reason. A setting to choose between
 * the two was considered and turned down: each order is wrong for one of the two jobs, so
 * a switch only asks which job the list should fail at.
 */
const byName = new Intl.Collator(undefined, { sensitivity: 'base' }).compare;

/** What the navigation needs of the notebooks. Shaped by the API, narrowed to what is drawn. */
export interface NotebookData {
  notebooks: { id: string; name: string; count: number; emoji?: string | null }[];
  unfiled: number;
}

/**
 * Which screen the rows are drawn beside. The places at the top mark themselves only
 * over the notes; the destinations on the floor mark themselves when they are the screen.
 */
export type NavPlace = 'notes' | 'trash' | 'settings' | 'other';

interface NotebookNavProps {
  /** Defaults to the notes: the phone's drawer only exists over them. */
  place?: NavPlace | undefined;
  notebook: string | undefined;
  /** Selected tags, only to know whether "All notes" is the current scope. */
  selectedTags: string[];
  notebooks: { data: NotebookData | undefined };
  trashed: number;
  /** Every tag with its count, in the API's order: the most used first. */
  tags: TagCount[];
  /**
   * Every saved view of the account, by notebook then place (`viewsQuery`). Passed in
   * rather than asked for here, as the notebooks are, so the rows stay a function of
   * their props and each surface decides where its data comes from.
   */
  views?: NotebookView[] | undefined;
  /** The open view's id, the address's `saved`: which view row is where you are. */
  saved?: string | undefined;
  /**
   * Called after a scope is picked. The phone's drawer closes itself here, because the
   * list behind it has changed; a surface that is always on screen passes nothing.
   * Not called for entering a notebook that has saved views: see `entered`.
   */
  onNavigate?: (() => void) | undefined;
  /**
   * The labels are clipped from view: a desktop's rail drawn as a strip of icons. The
   * rows then carry their label as a tooltip too, since a glyph alone says less than a
   * word; the stylesheet does the clipping, this only adds the tips (`tooltips.ts`).
   */
  labelsHidden?: boolean | undefined;
  /** The last thing on the floor: the desktop rail puts the account here. */
  footer?: ReactNode;
}

/**
 * Where the notes are: the rows of places, and the floor of destinations.
 *
 * A notebook is a place you go, not a filter you apply. The app has said so all along in
 * the one rule the picker carries (choosing a notebook clears the tags, because the two
 * are different kinds of question) and Evernote, Apple Notes and the Android app all draw
 * it as navigation. On the web it had become a `<select>` two taps inside a sheet headed
 * "Filter notes", which is the weakest reading of it available.
 *
 * The shape of it is Keep's: a glyph on every row, the places at the top under a section
 * head that carries the way to edit them, and on the floor the things that are not
 * places (Trash, then Settings) as plain rows. Settings used to be behind the avatar,
 * which on a phone was the one screen with no topbar to show the avatar on; a row on the
 * floor is one tap from the ☰ and is where every drawer people arrive from puts it. Sign
 * out stays behind the avatar on purpose: it is rare and disruptive, and a row for it on
 * this floor would sit a thumb's width under Settings in a list of places to go.
 *
 * The rows alone, with no surface of their own: the phone's `NotebookDrawer` puts them in
 * a sheet from the side, and a desktop can put them somewhere permanent. Nothing here
 * knows which.
 */
export function NotebookNav({
  place = 'notes',
  notebook,
  selectedTags,
  notebooks,
  trashed,
  tags,
  views = [],
  saved,
  onNavigate,
  labelsHidden = false,
  footer,
}: NotebookNavProps) {
  /*
   * Whether the tags are shown. Closed to begin with (the notebooks are the places most
   * people move between, and a long tag list under them would push the floor out of
   * sight) and remembered, since someone who works by tag opens it every time. Not
   * `Disclosure`, whose own comment rules out state that anything else depends on; this
   * is a button with `aria-expanded`, and the stylesheet draws it with the same chevron.
   */
  const [tagsOpen, setTagsOpen] = usePersistentState<boolean>('navTagsOpen', false);
  const [allTags, setAllTags] = useState(false);
  const tagsId = useId();

  /*
   * The places are links, like the destinations: each is a URL, and a link can be opened
   * in a new tab, middle-clicked and copied, which a button cannot. The search each one
   * writes is a function of the current one, so that what is kept is kept: the date range
   * is how you are looking, not what at, and it rides along.
   *
   * The sort does not, though it once did. Each place opens in the order it was last left
   * in (`rememberedSort`): a notebook of receipts wants its newest first and one of
   * recipes wants A–Z, and the order that suited the place being left said nothing about
   * the one being entered. It is written into the link rather than filled in on arrival so
   * that the list is fetched once, in the right order, instead of in the old one first.
   *
   * Picking a scope clears the tags, the same rule the notebook select followed: tags
   * cross notebook boundaries, so carrying one into a new notebook routinely lands on an
   * empty list with no visible cause. Field filters go with them: a field belongs to the
   * notebook being left. So does an open saved view, and its date range with it
   * (`leavingView`): a place is not the view.
   *
   * The search text goes too. It used to ride along, on the reasoning that a search
   * that found nothing in one notebook could be carried to the next, or out to All
   * notes, to try there; in use, picking a place is going somewhere, and arriving at a
   * list narrowed by words typed about the last place read as the place being nearly
   * empty. All notes included, so the rule has no exception to learn. The cost is that
   * widening a search out of a notebook means typing it again.
   */
  const scopeOf = (next: string | undefined) => (prev: Record<string, unknown>) => ({
    ...prev,
    notebook: next,
    tag: undefined,
    field: undefined,
    q: undefined,
    ...leavingView(prev),
    ...rememberedSort(next),
  });

  /*
   * A tag as a place: every note carrying it, across all notebooks (Evernote's tag view).
   * The notebook goes, and with it the field filter, which belongs to it; the order is
   * the one All notes remembers, since a tag place is the whole archive narrowed, and the
   * dates stay. The search text goes, as it does for a notebook (`scopeOf`). Only ever
   * one tag from here: narrowing to several is the filter sheet's job, where a tag is a
   * refinement of where you are rather than a place.
   * A search pick made from All notes with nothing else set lands on this same URL, so
   * the row marks it (see `ScopeMatches`).
   */
  const tagOf = (name: string) => (prev: Record<string, unknown>) => ({
    ...prev,
    tag: [name],
    notebook: undefined,
    field: undefined,
    q: undefined,
    ...leavingView(prev),
    ...rememberedSort(undefined),
  });

  /** A place was picked; a drawer closes behind it. */
  const picked = () => onNavigate?.();

  /*
   * A notebook with saved views was entered from somewhere else. The pick is not
   * reported, so a drawer stays open over it: the views are listed only under the
   * notebook you are in, and with the drawer closing on the way in, a view was four
   * steps from the list (open, notebook, open again, view). Now the notebook's row is
   * the first tap and the view the second, and whoever wanted the whole notebook taps its
   * row again, which is by then the current place and closes the drawer as any pick does
   * (or swipes the drawer away: the list behind it has already changed).
   *
   * The cost is that these notebooks take one tap more than the others to reach whole,
   * and that which notebooks they are is only learned by tapping. Tried against that: the
   * views of every notebook always listed (a drawer several screens long), and a chevron
   * on the row (a second target on every row, and an open state per notebook to keep).
   *
   * Only where there is a drawer to keep open. On the rail nothing closes either way.
   *
   * The views grow in under the row, which may be the last one on screen, and a drawer
   * held open for views nobody can see is worse than one that closed. So once they have
   * grown they are scrolled to, by the least that shows them and not at all when they
   * already are in sight.
   *
   * "Once they have grown" is taken from the growing itself. It was first a timer of the
   * collapse's length from the tap, but the views start growing only when the router has
   * committed and the layout has drawn the new notebook, which on a slow phone is well
   * after the tap: the timer then fired on a box still short, and scrolled to that.
   */
  const entered = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onNavigate) return;
    const row = e.currentTarget;
    // Long enough for any route change; past it the views are not coming.
    const giveUp = performance.now() + 2000;
    const look = () => {
      // The drawer was closed, or the rows redrawn, in the meantime.
      if (!row.isConnected) return;
      // `Collapse` is the row's next sibling once the notebook is the place.
      const grown = row.nextElementSibling;
      if (!grown?.classList.contains('collapse')) {
        if (performance.now() < giveUp) requestAnimationFrame(look);
        return;
      }
      const reduced = prefersReducedMotion();
      let shown = false;
      const show = () => {
        if (shown || !grown.isConnected) return;
        shown = true;
        // Optional call: jsdom has no `scrollIntoView`.
        grown.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
      };
      if (reduced) return show();
      // The box's own transition, not a row's hover bubbling up through it. The timer is
      // for a transition that never runs or is cut short, which ends with no event.
      grown.addEventListener('transitionend', (end) => end.target === grown && show());
      window.setTimeout(show, COLLAPSE_MS + 100);
    };
    requestAnimationFrame(look);
  };

  /*
   * All notes means no notebook *and* no tags: the unnarrowed list, not merely unfiled.
   * Every place is gated on being over the notes at all: on the trash or in settings the
   * URL still carries a notebook, and lighting its row there would say the trash is in it.
   */
  const here = place === 'notes';
  const allActive = here && !notebook && selectedTags.length === 0;
  /*
   * The notebook the list is in, matched without case as the list's filter matches it
   * (`?notebook=receipts` is Receipts), and the open view among its own. Only that
   * notebook lists its views: the rail stays as short as the notebooks, and entering a
   * notebook is the one click that shows what was saved in it, with no chevron to find
   * and no open state to remember per notebook.
   */
  const currentNotebook =
    here && notebook && notebook !== UNFILED
      ? notebooks.data?.notebooks.find((nb) => sameName(nb.name, notebook))
      : undefined;
  const viewsOf = (id: string) => views.filter((v) => v.notebookId === id);
  const openView =
    currentNotebook && saved !== undefined ? viewsOf(currentNotebook.id).find((v) => v.id === saved) : undefined;
  const inboxActive = here && notebook === UNFILED;
  /** The one tag that is the place, when a tag is: no notebook, exactly one tag. */
  const tagPlace = here && !notebook && selectedTags.length === 1 ? selectedTags[0] : undefined;
  /*
   * The tags listed: the first `TAG_CAP` by use. The current tag is always among them,
   * past the cap or not (the same rule that keeps the Inbox on screen while it is where
   * you are) so the navigation never fails to say where you are. Once the full list is
   * asked for it says so, and the current tag is in that.
   */
  const usedTags = tags.slice(0, TAG_CAP);
  const capped = tags.length > TAG_CAP;
  const currentPastCap =
    !allTags && tagPlace !== undefined && !usedTags.some((t) => sameName(t.name, tagPlace))
      ? tags.find((t) => sameName(t.name, tagPlace))
      : undefined;
  const shownTags = currentPastCap ? [...usedTags, currentPastCap] : usedTags;
  /*
   * Every tag by name, under the most used rather than in place of them: the rows already
   * on screen stay where they were when the rest arrive, and the index is whole, so a tag
   * looked for by name is where the alphabet says even when it is also in the head.
   */
  const indexTags = allTags && capped ? [...tags].sort((a, b) => byName(a.name, b.name)) : [];
  /** A tag's row; `list` keeps its key apart when the tag is in both lists. */
  const tagRow = (t: TagCount, list: 'used' | 'all') => {
    // Without case, as the filter matches: `?tag=receipts` is Receipts.
    const on = tagPlace !== undefined && sameName(tagPlace, t.name);
    return (
      <Link
        key={`${list}:${t.name}`}
        to="/notes"
        search={tagOf(t.name)}
        className={on ? 'drawer-item current' : 'drawer-item'}
        aria-current={on ? 'true' : undefined}
        title={t.name}
        onClick={picked}
      >
        <TagIcon />
        <span className="drawer-item-label">{t.name}</span>
        <RollingCount className="tag-count" value={t.count} />
      </Link>
    );
  };
  /** The tooltip a strip's row needs, and a full-width row does not. */
  const tip = (label: string) => (labelsHidden ? label : undefined);

  return (
    <>
      <nav className="drawer-list">
        <Link
          to="/notes"
          search={scopeOf(undefined)}
          className={allActive ? 'drawer-item current' : 'drawer-item'}
          aria-current={allActive ? 'true' : undefined}
          data-tip={tip('All notes')}
          data-tip-side="right"
          onClick={picked}
        >
          <NotesRowIcon />
          <span className="drawer-item-label">All notes</span>
        </Link>

        {/*
            "Inbox" is the label for having no notebook: the same bucket the API and the
            UNFILED sentinel call unfiled. Offered only when there is something in it, since
            otherwise it leads to a guaranteed empty list; it stays while it is the active
            scope so the navigation never fails to show where you are.
        */}
        {((notebooks.data?.unfiled ?? 0) > 0 || notebook === UNFILED) && (
          <Link
            to="/notes"
            search={scopeOf(UNFILED)}
            className={inboxActive ? 'drawer-item current' : 'drawer-item'}
            aria-current={inboxActive ? 'true' : undefined}
            data-tip={tip('Inbox')}
            data-tip-side="right"
            onClick={picked}
          >
            <InboxRowIcon />
            <span className="drawer-item-label">Inbox</span>
            <RollingCount className="tag-count" value={notebooks.data?.unfiled ?? 0} />
          </Link>
        )}

        <hr className="drawer-rule" />

        {/*
            The section's name, and the way to change what is in it.

            Keep heads its labels the same way (a muted word on the left, Edit on the
            right) and the reason is that the rows below are places to go, so anything that
            changes them has to live outside the rows or every row would need two targets.
            Edit is a `Link` to the notebooks page, which navigates away. Shown even with no
            notebooks: the way to make the first one is the row at the end of this section.
        */}
        <div className="drawer-section">
          <span className="drawer-section-label">Notebooks</span>
          <Link to="/settings/notebooks" className="drawer-section-action">
            Edit
          </Link>
        </div>

        {notebooks.data?.notebooks.map((nb) => {
          const inside = currentNotebook?.id === nb.id;
          /*
           * One place is current at a time. With one of its views open the view's row is
           * where you are, and the notebook's row is only the way back to the whole of it:
           * marked as the parent of the current row (`.drawer-parent`, its words in the
           * current row's weight with no fill), so the pair still reads as one place and
           * the fill says which part of it is on screen.
           */
          const on = inside && openView === undefined;
          const nbViews = viewsOf(nb.id);
          return (
            <Fragment key={nb.id}>
              <Link
                to="/notes"
                search={scopeOf(nb.name)}
                // `drawer-place-notebook` is how a strip knows to hide these: a notebook with
                // no emoji draws the same book as every other, so as icons alone they would be
                // a column of identical squares, and the strip is opened to tell them apart.
                className={[
                  'drawer-item drawer-place-notebook',
                  on && 'current',
                  inside && openView !== undefined && 'drawer-parent',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-current={on ? 'true' : undefined}
                // A name can be longer than the column; the row ellipsises it and the
                // tooltip carries the rest, the way `.overflow-label` does for an address.
                title={nb.name}
                onClick={nbViews.length > 0 && !inside ? entered : picked}
              >
                <NotebookGlyph emoji={nb.emoji} />
                <span className="drawer-item-label">{nb.name}</span>
                <RollingCount className="tag-count" value={nb.count} />
              </Link>
              {/*
                  The notebook's saved views, under it while it is where you are. They grow
                  in rather than appear (`Collapse`, as the tags do), so entering a notebook
                  pushes the rows below it down instead of jumping them. A row per view, a
                  link to the whole address the view keeps (`viewSearch`), and no count: a
                  count would be a second query per view on every change, for a number the
                  list's own head gives the moment the view is open.
              */}
              <Collapse open={inside && nbViews.length > 0} className="drawer-views">
                {nbViews.map((v) => {
                  const current = openView?.id === v.id;
                  return (
                    <Link
                      key={v.id}
                      to="/notes"
                      search={viewSearch(nb.name, v)}
                      className={current ? 'drawer-item drawer-view current' : 'drawer-item drawer-view'}
                      aria-current={current ? 'true' : undefined}
                      title={v.name}
                      onClick={picked}
                    >
                      <ViewRowIcon />
                      <span className="drawer-item-label">{v.name}</span>
                    </Link>
                  );
                })}
              </Collapse>
            </Fragment>
          );
        })}

        {/*
            Making another notebook, as the last row of the notebooks rather than a control
            on the floor: it is about the list above it, and Keep ends its labels the same
            way. It navigates away, which is why it never calls `onNavigate`: a drawer is
            unmounted by the route change and has nothing left to close. `?new=1` opens
            the chooser of Blank and templates there, rather than leaving the person to
            find the create row on a page they did not ask for.
        */}
        <Link to="/settings/notebooks" search={{ new: 1 }} className="drawer-item drawer-new">
          <PlusRowIcon />
          <span className="drawer-item-label">New notebook</span>
        </Link>

        {/*
            The tags, under the notebooks, as Evernote lists them. A section only when
            there are any: an empty "Tags" head would be a promise with nothing under it.
            Its head opens and closes the list, and carries the way to edit the tags the
            way the notebooks' head does.
        */}
        {tags.length > 0 && (
          <>
            <hr className="drawer-rule" />
            <div className="drawer-section">
              <button
                type="button"
                className="drawer-section-toggle"
                aria-expanded={tagsOpen}
                aria-controls={tagsId}
                onClick={() => setTagsOpen((open) => !open)}
              >
                Tags
              </button>
              <Link to="/settings/tags" className="drawer-section-action">
                Edit
              </Link>
            </div>
            <Collapse open={tagsOpen} id={tagsId} className="drawer-tags">
              {shownTags.map((t) => tagRow(t, 'used'))}
              {indexTags.length > 0 && (
                <>
                  {/* A head of the section's own shape, so the index reads as a second
                      list rather than more of the first. */}
                  <div className="drawer-section">
                    <span className="drawer-section-label">All tags</span>
                  </div>
                  {indexTags.map((t) => tagRow(t, 'all'))}
                </>
              )}
              {!allTags && capped && (
                <button
                  type="button"
                  className="drawer-item drawer-new"
                  onClick={() => setAllTags(true)}
                >
                  <span className="drawer-item-label">Show all {tags.length} tags</span>
                </button>
              )}
            </Collapse>
          </>
        )}
      </nav>

      {/*
          The floor: the destinations that are not places notes live. Each is a different
          view rather than a narrowing of this one. Both navigate away, so neither closes a
          drawer by hand.
      */}
      {/*
          Marked `current` by which screen this is beside, never by the router's own
          `active` class on the link: the router would light Trash from the moment the
          trash opened whatever the rest of the page said, and the phone's drawer, which
          only ever exists over the notes, marks neither. `aria-current="page"` rather than
          the places' `"true"`, because a destination is a page and a place is a scope.
      */}
      <div className="drawer-foot">
        <hr className="drawer-rule" />
        <Link
          to="/trash"
          className={place === 'trash' ? 'drawer-item current' : 'drawer-item'}
          aria-current={place === 'trash' ? 'page' : undefined}
          data-tip={tip('Trash')}
          data-tip-side="right"
        >
          <TrashRowIcon />
          <span className="drawer-item-label">Trash</span>
          {trashed > 0 && <RollingCount className="tag-count" value={trashed} />}
        </Link>
        <Link
          to="/settings"
          className={place === 'settings' ? 'drawer-item current' : 'drawer-item'}
          aria-current={place === 'settings' ? 'page' : undefined}
          data-tip={tip('Settings')}
          data-tip-side="right"
        >
          <SettingsRowIcon />
          <span className="drawer-item-label">Settings</span>
        </Link>
        {footer}
      </div>
    </>
  );
}
