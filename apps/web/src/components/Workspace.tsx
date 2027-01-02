import { useEffect, useMemo, useRef, useState } from 'react';
import { noteOpened } from '../store/library.js';
import { openSitePath, sitePathOpener } from '../useHostApp.js';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EditorView } from '@codemirror/view';
import type { FieldDef, FieldType, FieldValue, Note, NoteRevisionSummary } from '@unbent/shared';
import { remoteImageUrls, unreadFiles } from '@unbent/shared';
import {
  dropAttachmentLinks,
  markdownState,
  relinkWebImageChanges,
  rewriteDocument,
  webImageUrls,
} from '../editor/links.js';
import { useSettledBody } from '../useSettledBody.js';
import * as api from '../notes-api.js';
import { isOfflineError, isStatus } from '../notes-api.js';
import * as actions from '../store/actions.js';
import { useOutbox, useSyncStatus } from '../store/use-outbox.js';
import { useFeedState } from '../store/use-feed-state.js';
import { isWhole } from '../store/feed.js';
import { NotSyncedMark } from './NotSyncedMark.js';
import { useOffline } from '../connectivity.js';
import {
  buildNotePatch,
  holdsTheirChanges,
  rebaseAfterAck,
  rememberFieldDefs,
  seedFrom,
  seedFromKeepingHeld,
  unstoreableFieldIds,
  type NoteDraft,
} from '../note-patch.js';
import { useAutosave, SAVE_LABEL } from '../useAutosave.js';
import { usePersistentState, clamp } from '../usePersistentState.js';
import {
  useCameFromList,
  registerEditorFocus,
  focusActiveListItem,
  focusEditor,
} from '../useListKeys.js';
import { registerOpenNoteFieldEdit, registerOpenNoteFilingEdit } from '../open-note-fields.js';
import { useIsNewNote } from '../useNewNote.js';
import { holdPage } from '../busy.js';
import { useMediaQuery, MOBILE_QUERY, TOUCH_QUERY } from '../useMediaQuery.js';
import { useKeyboardInset } from '../useKeyboardInset.js';
import {
  attachmentsQuery,
  configQuery,
  noteQuery,
  notebooksQuery,
  notebookFieldsQuery,
  tagsQuery,
  keys,
  invalidateNoteMembership,
} from '../queries.js';
import { Editor } from './Editor.js';
import { indexUploadedFile } from '../index-files.js';
import { Preview } from './Preview.js';
import { useAttachmentFilenames } from '../useAttachmentFilenames.js';
import { usePdfAttachments } from '../usePdfAttachments.js';
import { EditorToolbar, type NoteView } from './EditorToolbar.js';
import { Attachments } from './Attachments.js';
import { ResizeHandle } from './ResizeHandle.js';
import { OverflowMenu } from './OverflowMenu.js';
import { HistorySheet, skippedPhrase } from './HistorySheet.js';
import type { HistoryCurrent } from './HistoryChanges.js';
import type { PropValue } from '../note-diff.js';
import { caretBelowEnd } from '../editor/rich-markdown.js';
import { noteDropZone } from '../editor/drop-zone.js';
import { PendingUploads } from '../editor/attach.js';
import { formatRevisionWhen } from './format-when.js';
import { Button } from './Button';
import { BackArrow } from './BackArrow.js';
import { FilingRows } from './FilingRows.js';
import { NoteDates } from './NoteDates.js';
import { NoteFields } from './NoteFields.js';
import { Confirm } from './Confirm.js';
import { Snackbar } from './Snackbar.js';
import { AutofillIcon, CancelIcon } from './icons.js';
import { LegalLink } from './LegalLink.js';
import { formatFieldValue } from './format-field.js';
import { applySaveToLists } from '../list-cache.js';
import { onBackArrowClick } from '../note-nav.js';
import { FILLED_MS, FILLED_STAGGER_MS, filledMarks, filledStyle } from './filled.js';
import {
  applyAutofill,
  describeChanges,
  isEmptyChanges,
  planAutofill,
  type AutofillChanges,
} from '../autofill.js';
import { autofillExplained, markAutofillExplained } from '../autofill-notice.js';
import { usePlan } from '../use-plan.js';
import { isFreeNotesFull, showFreeNotesFull } from '../free-notes.js';
import { useTagColors } from './use-tag-colors.js';

/** The editor's share of the pane row when split evenly, and the limits a drag respects. */
const EDITOR_DEFAULT = 0.5;
const EDITOR_MIN = 0.2;
const EDITOR_MAX = 0.8;


interface WorkspaceProps {
  noteId: string;
  /** Trashed notes are readable but never written to. */
  readOnly?: boolean;
  /** Where the mobile back arrow returns to. The trash renders this same component. */
  backTo?: '/notes' | '/trash';
}

/** What the History sheet is handed before it has ever been opened. */
const CLOSED_HISTORY: HistoryCurrent = { title: '', body: '', notebook: null, tags: [], fields: [] };

/**
 * The ✕ that closes a note open beside a table or the cards. Why it exists, and why it is
 * a cross and not the arrow, is said where the loaded note draws it; it is a component
 * because the failed note's head draws the same one, and two copies of a link whose
 * `replace` and click handler both matter would drift.
 */
function NoteClose({ backTo }: { backTo: '/notes' | '/trash' }) {
  const router = useRouter();
  const back = onBackArrowClick(router, backTo);
  return (
    <Link
      to={backTo}
      search={(p) => p}
      replace
      onClick={(e) => {
        // Focus goes to the note's row before the note goes, while the row is still the
        // one marked active and so still findable. This link unmounts with the note, and
        // focus left on it falls to the body: Enter on the ✕ then put the next Tab at
        // the top of the page, where Escape on a row leaves it on the row. Not for a
        // click that opens the list in another tab, which closes nothing here.
        if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) focusActiveListItem();
        back(e);
      }}
      className="icon-btn note-close"
      aria-label="Close note"
      data-tip="Close note"
    >
      <CancelIcon />
    </Link>
  );
}

export function Workspace({ noteId, readOnly: inTrashView = false, backTo = '/notes' }: WorkspaceProps) {
  const navigate = useNavigate();
  const router = useRouter();
  /** A link in the note written from the root of the site, followed in place; see `sitePathOpener`. */
  const openPath = (path: string) => openSitePath(router, path);
  const pathOpener = (path: string) => sitePathOpener(router, path);
  const queryClient = useQueryClient();
  const { data: note, error, refetch } = useQuery(noteQuery(noteId));
  /*
     A trashed note is read-only wherever it is opened, not only from the trash. The
     server serves one by id so the trash can show it, which means a link saved before the
     note was deleted, or a note trashed on another device while it is open here, now
     loads instead of failing, and would load editable, with every save refused, if this
     followed the route alone.
  */
  const inTrash = inTrashView || note?.deletedAt !== undefined;
  /*
     And read-only when the account's plan has ended (MAK-108): every write but a delete
     is refused by the server, so the inputs say so before anyone types rather than after
     a refused save. The same `readOnly` the trash uses for the inputs, and not for the
     rest: the trash withdraws the ⋯ menu and the files panel, because a trashed note has
     nothing to do but come back; a lapsed account keeps Download and Delete, and its
     files to open, download and delete, which is what the banner promises. Only the
     writes go: History's restore, Duplicate, saving web images, adding a file.
  */
  const { inactive: planInactive } = usePlan();
  const readOnly = inTrash || planInactive;
  /*
     Opening a note is how its files become searchable offline without keeping its whole
     notebook: the device holds the text of the files of the last few hundred notes opened
     on it (`noteOpened`). Not a trashed note's: it is on its way out.
  */
  const openedId = note && !readOnly ? note.id : undefined;
  useEffect(() => {
    if (openedId) noteOpened(openedId);
  }, [openedId]);
  /*
     Offline, the note is as editable as ever: it is read from the local copy of the
     library and a save goes to the outbox, which replays when the connection returns.
     What offline does stop is what needs the server now (Auto-fill, the ⋯ menu's
     actions, a file upload) and those fade in place rather than the whole note locking.

     Except in a tab that holds the library but not yet its outbox's lock (a moment
     during a hand-over, or for good in a browser without Web Locks): a save there is a
     request made now, which offline fails and rolls back, so that tab locks the note
     while offline (`stranded`, below). A tab whose library another tab holds is that
     tab's client (`store/client-library.ts`): its saves go to the holder's outbox and
     its `durable` is the holder's, mirrored, so it is stranded exactly when the holder
     is.
  */
  const offline = useOffline();
  const notebooks = useQuery(notebooksQuery());
  const tags = useQuery(tagsQuery());
  const tagColor = useTagColors();
  const config = useQuery(configQuery());

  const [draft, setDraft] = useState<{
    title: string;
    body: string;
    tags: string[];
    notebook: string | null;
    /** Custom field values by field id. Replaced, never mutated: autosave compares by reference. */
    fields: Record<string, FieldValue | null>;
  }>({ title: '', body: '', tags: [], notebook: null, fields: {} });

  /**
   * The notebook the draft names, as the list knows it, for its id. By name because that
   * is what the draft and the picker hold: ids never leave the database's world except
   * to address a notebook's own settings, which is what this one is for.
   */
  const currentNotebook = notebooks.data?.notebooks.find(
    (nb) => nb.name.toLowerCase() === draft.notebook?.toLowerCase(),
  );
  const fieldDefs = useQuery(notebookFieldsQuery(currentNotebook?.id));
  /*
     Every definition this session has loaded, not only the current notebook's.

     A newly typed value has no stored row yet, so the patch can encode it only from a
     definition. Changing the notebook swaps `fieldDefs` for the new notebook's (or
     undefined while they load) and used to drop that value: Amount typed, note filed,
     Amount gone. The editor still renders `fieldDefs.data`; this list is for the save.
  */
  const seenFieldDefs = useRef(new Map<string, FieldDef>());
  const knownFieldDefs = rememberFieldDefs(seenFieldDefs.current, fieldDefs.data);
  /*
     The fields the editor draws an input for, which is what decides whether a half-typed
     value is held, not every one seen. A value whose field the notebook no longer has
     (filed elsewhere, or deleted in another tab) has no input: at most a read-only row
     carried from the old notebook. Holding it would keep the head on Unsaved over
     nothing the person can finish. An unfiled note draws none. Undefined while the
     notebook's are loading, and then nothing is narrowed, or a first value typed a moment
     before would snap back in the gap. In a ref because the outbox's and the feed's
     subscriptions read it, and they hold the render that subscribed.
  */
  const editableFieldIds = useMemo(
    () => (draft.notebook === null ? new Set<string>() : fieldDefs.data && new Set(fieldDefs.data.map((d) => d.id))),
    [draft.notebook, fieldDefs.data],
  );
  const editableFieldIdsRef = useRef(editableFieldIds);
  editableFieldIdsRef.current = editableFieldIds;
  /** Which note `draft` was seeded from; guards autosave against a not-yet-seeded draft. */
  const [draftFor, setDraftFor] = useState<string | null>(null);
  /**
   * Editor is uncontrolled: the open note's saved body is its seed, and a remount (the
   * revision) is how it is given another text. The override is that other text when it
   * is not the saved body (a draft put back on screen after a refused save, see
   * `showDraft`), and it names its note, since the editor mounts for a new note in the
   * render before the effects that seed the draft run: an override left over from the
   * previous note would otherwise seed this one. Showing a conflict's draft once cleared
   * the override instead, so the editor showed the server's body under a draft that held
   * the typing, and the next keystroke would have saved the body without it (found on
   * the preview, 2026-10-02).
   */
  const [editorRevision, setEditorRevision] = useState(0);
  const [editorOverride, setEditorOverride] = useState<{ noteId: string; body: string } | null>(null);

  /**
   * Which of the three views the note is showing.
   *
   * One value rather than the two booleans this used to be. `showPreview` ("is there a
   * second pane") and `richEditor` ("which editor") were independent, so they could
   * express states that had no meaning (a rich editor beside a preview is the same
   * document rendered twice) and a phone needed a third variable to say which of the two
   * panes it was actually looking at. Three exclusive views need none of that.
   *
   * `preview` is deliberately not restored. It is somewhere you go to read what you just
   * wrote, never the state you want a note to open in, and persisting it meant every note
   * you opened landed on a pane you cannot type into. The editing views persist, so the
   * choice that is a real preference (which editor you write in) survives a reload.
   */
  const [noteView, setNoteView] = usePersistentState<NoteView>('noteView', 'rich', (raw) =>
    raw === 'rich' || raw === 'source' ? raw : undefined,
  );

  /**
   * Show the rendered note beside the source rather than instead of it.
   *
   * A modifier on the source view, not a fourth view (see `NoteView`). Persisted because
   * it is a genuine working preference, and device-local because it is really a statement
   * about how much screen this machine has: a stored `true` from a wide monitor should not
   * follow the user to a laptop. Off by default; the split is the specialist's layout, and
   * defaulting it on is what made the preview feel like half the app.
   */
  const [splitPreview, setSplitPreview] = usePersistentState('splitPreview', false);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  /*
     The view as it is now, for a rewrite that lands after a round trip. `editorView` is
     the render's: a closure from the press holds the view that was mounted then, and
     `Editor` rebuilds its view when rich/source is switched and on every
     `editorRevision`. CodeMirror takes a dispatch to a destroyed view without a word (it
     stores the state and returns), so a "Save web images" or a Delete that finished after
     a switch stored the files and left the body unchanged, with the head saying "Saved".
     Set from `onViewReady` itself rather than mirrored from the state, so it is null from
     the moment the old view is destroyed, before React has re-rendered.
  */
  const editorViewRef = useRef<EditorView | null>(null);
  const announceView = (view: EditorView | null) => {
    editorViewRef.current = view;
    setEditorView(view);
  };
  const editorViewNow = () => editorViewRef.current;

  // Which files are PDFs regardless of what they are named; both panes render from it.
  const pdfFilenames = usePdfAttachments(noteId);
  // Every file's name, so a picture asked for before its upload landed is drawn once it has.
  const attachmentFilenames = useAttachmentFilenames(noteId);

  /**
   * Whether this note was reached with the sidebar's arrow keys.
   *
   * If it was, the editor must not take focus on mount: the next arrow press belongs to
   * the list. Every other way of opening a note (a click, a fresh load, a shared link)
   * still lands in the editor ready to type.
   */
  const cameFromList = useCameFromList();

  /**
   * Whether the New note button made this note a moment ago.
   *
   * The one case where the caret belongs in the title rather than in the body: a new note
   * starts with its name, and every other way of opening one means adding to something
   * already named. See the effect below and the editor's `autoFocus`.
   */
  const isNewNote = useIsNewNote(noteId);
  const titleRef = useRef<HTMLInputElement>(null);

  /**
   * How much of the pane row the editor gets, 0–1.
   *
   * A fraction rather than two pixel widths so the split stays proportional when the
   * window resizes. Same split as the sidebar between a live drag value and the stored
   * one: a pointermove writing to localStorage sixty times a second would hit disk on
   * every frame.
   */
  const [storedFraction, setStoredFraction] = usePersistentState(
    'editorFraction',
    EDITOR_DEFAULT,
    (raw) =>
      typeof raw === 'number' && raw >= EDITOR_MIN && raw <= EDITOR_MAX ? raw : undefined,
  );
  const [fraction, setFraction] = useState(storedFraction);
  useEffect(() => setFraction(storedFraction), [storedFraction]);
  const panesRef = useRef<HTMLDivElement>(null);

  /*
     The whole note takes a dragged file, not only the lines its text fills: on a new
     note, one line. See `noteDropZone` for where a file let go off the text lands. Not in
     the preview, where the Attach button is off too: the editor is hidden there, so the
     drop would have no point to show and nothing to show it on.
  */
  const columnRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const zone = columnRef.current;
    if (!zone || !editorView || noteView === 'preview') return;
    return noteDropZone(zone, editorView);
  }, [editorView, noteView]);

  /**
   * Whether this is a one-pane width.
   *
   * Used for two things only: docking the toolbar, and withholding the split-preview
   * control where there is no room for a second pane. Which view is showing is the same
   * question at every width now, so this no longer decides what renders.
   */
  const isMobile = useMediaQuery(MOBILE_QUERY);

  /**
   * Whether opening this note would raise a keyboard.
   *
   * Deliberately not `isMobile`. The question here is whether focus costs half the screen,
   * which is about the keyboard rather than the layout, and the two disagree at both ends
   * (see `TOUCH_QUERY`).
   */
  const touch = useMediaQuery(TOUCH_QUERY);

  /**
   * How much of the viewport the on-screen keyboard covers.
   *
   * This is what lets the formatting bar sit above the keyboard on a phone rather than
   * underneath it. The bar is docked for the whole note view: twelve 44px controls cannot
   * fit one row at 375px, so left in flow it wrapped to two rows and cost 106px of every
   * screen whether or not anything was being typed.
   */
  const keyboardInset = useKeyboardInset();

  /*
     Lets the sidebar's Enter put the cursor in this note.

     At the end of the document rather than the start: Enter here means "add to this",
     which is where you would have clicked anyway. Registered while a view exists and
     withdrawn with it, so an Enter pressed between notes does nothing rather than
     reaching into a destroyed view.
  */
  useEffect(() => {
    if (!editorView) return;
    registerEditorFocus(() => {
      editorView.dispatch({ selection: { anchor: editorView.state.doc.length } });
      editorView.focus();
    });
    return () => registerEditorFocus(null);
  }, [editorView]);
  /**
   * Bumped when the draft is seeded again for the same note, so the autosave takes the new
   * seed as its baseline instead of as an edit to save.
   */
  const [seedGeneration, setSeedGeneration] = useState(0);

  /**
   * The copy of each note the draft is measured against: what it was seeded from, then
   * what each save came back as. A save sends only what differs from it, and names its
   * `updatedAt` so the server can refuse the save if the note has moved on since.
   *
   * Kept apart from the query cache's copy on purpose. That one is replaced by any
   * refetch, and a draft diffed against a copy it was never seeded from sends its stale
   * keys as edits: the phone's new title arrives in the cache, the draft still holds the
   * old one, and the next keystroke in the body writes the old title back, with a
   * precondition that passes, because it was taken from the same fresh copy.
   *
   * By note id rather than one ref, because a save can outlive the note being open:
   * switching notes flushes the outgoing draft after the incoming note has been seeded,
   * and that flush must still be measured against the note it belongs to.
   */
  const bases = useRef(new Map<string, Note>());
  /**
   * The notes whose base may be newer than the truth. The feed engine empties and
   * refills the collections on a `reset` (an operator's wind-back or load, which make
   * every row older, not newer) and the rule below that takes only a newer copy would
   * leave the open note showing what the wind-back removed: the list dropped the edit
   * and the note did not (MAK-196, found in the restore rehearsal). After a reset every
   * base is suspect until the next copy of its note has been taken, whatever its date.
   */
  const staleBases = useRef(new Set<string>());
  /** A base taken from a copy the server gave is current, whatever a reset said of the one before it. */
  const setBase = (id: string, copy: Note) => {
    bases.current.set(id, copy);
    staleBases.current.delete(id);
  };
  const feedState = useFeedState();
  const resets = feedState?.resets ?? null;
  const whole = feedState !== null && isWhole(feedState);
  const seenResets = useRef(resets);
  useEffect(() => {
    // No library (closed by a refused session, or changing hands) is not a reset of one;
    // the count the reopened library then reports is a first state, heard as below.
    if (resets === null) {
      seenResets.current = null;
      return;
    }
    if (resets === seenResets.current) return;
    const first = seenResets.current === null;
    seenResets.current = resets;
    // The first state a mounted workspace hears, or the first from a library opened again,
    // is a count, not a reset it lived through.
    if (first) return;
    for (const id of bases.current.keys()) staleBases.current.add(id);
  }, [resets]);

  /**
   * A save refused because the note changed on another device, with the note as it now
   * stands. The note head offers both ways out; the editor is locked until one is taken,
   * so the typing stays exactly as it was on screen. By id, so it never shows on another
   * note opened meanwhile.
   */
  const [conflict, setConflict] = useState<{ id: string; current: Note } | null>(null);
  const conflicted = conflict !== null && conflict.id === noteId;
  const conflictNotice = useRef<HTMLDivElement>(null);
  /*
     The notice sits under the head but scrolls with the note, and the refusal comes while
     someone is typing (on a long note, far below it). The inputs lock at the same moment,
     so without this the editor simply stops taking keys, with the two ways out off-screen
     above. Guarded because jsdom has no scrollIntoView, as `Confirm` guards it.
  */
  useEffect(() => {
    if (conflicted) conflictNotice.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [conflicted]);
  /**
   * Whether the note's inputs take edits: not while a conflict waits on a choice. Typing
   * on during one would only be refused again, and the choice is between two versions
   * the person can see: a third, still moving, would make it a guess.
   */
  const outbox = useOutbox();
  const sync = useSyncStatus();
  /** Offline in a tab whose writes would be requests: nothing typed here could be saved. */
  const stranded = offline && outbox !== null && !sync.durable;
  const frozen = conflicted || stranded;

  /*
     Leaving a note with the question unanswered drops what was typed there, as Reload
     would. The refused save is still held for a retry, and the switch would flush it: refused
     again, it set the save state the incoming note shows to "Not saved" with no notice to
     say why, kept the page held against the notice's Reload, and went out again on every tab hide.

     Declared before the autosave so this runs ahead of its own reset, which is where the
     flush happens.
  */
  useEffect(() => {
    if (!conflict || conflict.id === noteId) return;
    discard();
    outbox?.resolveConflict(conflict.id);
    setConflict(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId]);

  /*
     A conflict can arrive long after the save that caused it: the save was taken by the
     local copy at once and went to the server later, from the outbox, and the refusal
     comes back from there. By id, so one for another note waits for that note.

     The refusal brings the draft the save carried and the copy it was made from. When
     the note is open and that draft is what is on screen, nothing moves. When it is not
     (the note was closed when the refusal came, and reopened from the row, which the
     ended entry had rolled back to the server's copy), the draft is put back on screen
     and its base taken, so the choice is between the two versions that exist and "Keep
     mine" has something to keep. Typing since the refused save is left alone: the draft
     on screen already holds everything the refused one did.
  */
  useEffect(() => {
    if (!outbox) return;
    return outbox.subscribe((status) => {
      const c = status.conflicts.get(noteId);
      if (!c) return;
      const clean = isClean();
      if (clean && JSON.stringify(c.draft) !== JSON.stringify(draftRef.current)) showDraft(c.draft);
      setBase(noteId, c.base);
      setConflict((prev) => (prev?.id === noteId && prev.current === c.current ? prev : { id: noteId, current: c.current }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outbox, noteId]);

  /*
     The server's copy after a save of this note went through: the base the next save is
     made against. Reseeded only when nothing has been typed since and the copy differs
     from the draft (the server normalised something), so typing is never disturbed.
     While typing is still in flight the body stays, but whatever the person has not
     edited takes the answer's (`rebaseAfterAck`): a rename or a merge elsewhere can
     reach the answer without moving the note's date, and leaving the stale value
     against that base would send it next.
  */
  useEffect(() => {
    if (!outbox) return;
    return outbox.onAcknowledged((id, updated, sent) => {
      if (id !== noteId) {
        setBase(id, updated);
        return;
      }
      const clean = isClean();
      if (clean) {
        setBase(id, updated);
        if (JSON.stringify(seedFrom(updated)) !== JSON.stringify(draftRef.current)) {
          reseed(updated, draftRef.current);
        }
        return;
      }
      setBase(id, updated);
      rebaseDraft(sent, updated);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outbox, noteId]);

  /**
   * The field definitions seen so far, read when called rather than at render.
   * `rebaseDraft` and `reseed` run from the outbox's and the feed's subscriptions, which
   * hold the render that subscribed: for a note opened straight from a load, one from
   * before its notebook's definitions arrived. Without them a value typed into a field
   * the note had no row for has no type to be judged by, is not held, and snaps back.
   */
  function liveFieldDefs(): FieldDef[] {
    return [...seenFieldDefs.current.values()];
  }

  /**
   * Hands the open draft whatever the server's answer changed that the person has not
   * edited since `sent`, the draft the answered save carried. A functional update, so
   * typing that lands in the same tick is kept rather than overwritten.
   */
  function rebaseDraft(sent: NoteDraft, answer: Note) {
    const defs = liveFieldDefs();
    const editable = editableFieldIdsRef.current;
    setDraft((d) => {
      const next = rebaseAfterAck(d, sent, answer, defs, editable);
      return JSON.stringify(next) === JSON.stringify(d) ? d : next;
    });
  }

  /**
   * Re-seeds the open note from a copy of it the server just gave, rebuilding the editor
   * only when the body is what changed: a title or a tag from elsewhere has no reason to
   * throw away the caret and the undo history. The bump to `seedGeneration` makes the
   * autosave take the new copy as its baseline rather than as an edit to save.
   *
   * `keep` is the draft on screen when this reseed is automatic: a save's answer, or
   * the feed. Half-typed field values live only there; without them, `seedFrom` drops
   * the digits the person is still looking at. An explicit replace (theirs, a restore)
   * passes nothing, and takes the copy whole.
   */
  function reseed(from: Note, keep?: NoteDraft) {
    setBase(from.id, from);
    queryClient.setQueryData(keys.note(from.id), from);
    showDraft(keep ? seedFromKeepingHeld(from, keep, liveFieldDefs(), editableFieldIdsRef.current) : seedFrom(from));
  }

  /**
   * Puts a draft on screen as the autosave's baseline, rebuilding the editor only if
   * the body differs from what it shows, with that body as the seed, since the saved
   * body in the row is not it.
   */
  function showDraft(next: NoteDraft) {
    const showing = draftRef.current.body;
    setDraft(next);
    if (next.body !== showing) {
      setEditorOverride({ noteId, body: next.body });
      setEditorRevision((n) => n + 1);
    }
    setSeedGeneration((n) => n + 1);
  }

  // Seed the draft when a different note loads. Keyed on id, not on the note object,
  // so a background refetch never discards what is being typed. A note with a conflict
  // waiting on it is seeded from the refused draft and its base, not from the row, which
  // is the server's copy (see the conflict subscription above); the outbox may also
  // arrive after the note, and then that subscription does the same.
  useEffect(() => {
    if (!note) return;
    const waiting = outbox?.status().conflicts.get(note.id);
    setBase(note.id, waiting?.base ?? note);
    setDraft(waiting?.draft ?? seedFrom(note));
    setDraftFor(note.id);
    // The editor mounted with the saved body in the render before this; a waiting
    // draft's body is seeded by a remount with it.
    if (waiting && waiting.draft.body !== note.body) {
      setEditorOverride({ noteId: note.id, body: waiting.draft.body });
      setEditorRevision((n) => n + 1);
    } else {
      setEditorOverride(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, note !== undefined]);

  /*
     A new note opens with the caret in its title.

     Only a note that was just created. Opening one that already has a name means adding to
     it (you clicked it to write in it), so every other way in still lands in the editor,
     which is what its `autoFocus` below does. `cameFromList` outranks both: while the
     arrow keys are driving, the next press belongs to the list, not to either field.

     The field is empty, with the placeholder showing, rather than holding a selected
     "Untitled" to type over. A selection is lost to any stray click or arrow press (and
     on a phone, to the tap that puts the caret in the field at all) and the next
     keystroke then appends to the word instead of replacing it: "UntitledMeeting notes".
     Nothing can go wrong with an empty field, and nothing has to be typed over.

     Both flags are read as they stand when the note loads and are deliberately not
     dependencies, the same way the editor reads its own `autoFocus` at mount. Either can
     change while the note is open (a click clears one, Escape and Enter move the other)
     and re-running on that would drag the caret out of whatever it had reached and put it
     back in the title.
  */
  useEffect(() => {
    if (!note || !isNewNote || cameFromList) return;
    titleRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId, note !== undefined]);

  async function save(value: typeof draft) {
    const base = bases.current.get(noteId);
    if (!note || !base) return 'unchanged';
    /*
       The draft against the copy it came from: the save lands on the local copy at once
       and goes to the server from the outbox, with the base's date as its precondition,
       so a save made after another device saved this note is refused rather than
       written over it (MAK-113). The refusal, when there is one, comes back through the
       outbox's conflicts and the effect above; "Keep mine" sends the draft again against
       the copy the refusal brought. 'unchanged' when nothing the server can hold differs
       from the base (a space typed and deleted) so the head does not flash "Saved".
    */
    let outcome: Awaited<ReturnType<typeof actions.saveNote>>;
    try {
      outcome = await actions.saveNote({ noteId, value, base, definitions: liveFieldDefs() });
    } catch (err) {
      // No local copy on this device, so the server answered the save itself, and refused
      // it: the same choice, put the same way, now.
      if (!api.isNoteChanged(err)) throw err;
      if (noteIdRef.current !== noteId) {
        queryClient.setQueryData(keys.note(noteId), err.current);
        return 'unchanged';
      }
      setConflict({ id: noteId, current: err.current });
      throw err;
    }
    if (outcome === 'unchanged') return 'unchanged';
    if (typeof outcome === 'object') {
      // The server answered the save itself (no local copy, or a note the copy does
      // not hold yet) so no acknowledgement follows, and the answer is taken here as it
      // is there. A client tab's save is queued on the holder and comes back
      // `'queued'`, with the acknowledgement mirrored from there. Nothing typed since:
      // a reseed, whose new reset key re-arms the autosave's baseline. A rebase alone
      // would leave the baseline at what was sent, read the answer's changes as an
      // edit, and wipe "Saved" with a save that finds nothing.
      // "Typed since" goes by identity, not content: a keystroke typed and taken back is
      // equal to what was sent but already the autosave's pending value, and only a
      // rebase replaces that with the answer's tags and notebook before it goes out.
      setBase(noteId, outcome);
      queryClient.setQueryData(keys.note(noteId), outcome);
      if (noteIdRef.current === noteId) {
        if (draftRef.current !== value) rebaseDraft(value, outcome);
        else if (JSON.stringify(seedFrom(outcome)) !== JSON.stringify(value)) reseed(outcome, value);
      }
    }
    return undefined;
  }

  const editing = note !== undefined && !readOnly && draftFor === noteId;

  /*
     Lets the table beside this note change one of its fields. The edit lands in the draft
     and saves like one typed in the property list below. See `open-note-fields.ts` for
     why the table cannot save it directly. Withdrawn when this stops being the note
     being edited.
  */
  useEffect(() => {
    if (!editing) return;
    return registerOpenNoteFieldEdit(noteId, (fieldId, value) =>
      setDraft((d) => ({ ...d, fields: { ...d.fields, [fieldId]: value } })),
    );
  }, [editing, noteId]);

  /*
     And its filing, for a bulk action on the list that includes this note: the notebook
     it was moved to, the tags it gained or lost. Into the draft for the same reason:
     the next autosave would otherwise write the old filing back over the batch.
  */
  useEffect(() => {
    if (!editing) return;
    return registerOpenNoteFilingEdit(noteId, (change) =>
      setDraft((d) => ({
        ...d,
        ...(change.notebook !== undefined ? { notebook: change.notebook } : {}),
        ...(change.tags ? { tags: change.tags(d.tags) } : {}),
      })),
    );
  }, [editing, noteId]);

  const {
    state: saveState,
    flush,
    discard,
  } = useAutosave(draft, save, {
    // Never autosave while viewing the trash: a note in the bin is a record of what was
    // deleted, and writing to it would be editing something the user believes is gone.
    // `draftFor === noteId` keeps a draft still holding the previous note's text from
    // being written over this one during the render between navigation and reseeding.
    enabled: editing,
    resetKey: `${noteId}:${seedGeneration}`,
    isConflict: api.isNoteChanged,
  });

  /** Reload: the other device's version, and the typing here dropped. */
  function takeTheirs() {
    if (!conflict) return;
    discard();
    outbox?.resolveConflict(conflict.id);
    setBase(conflict.id, conflict.current);
    setConflict(null);
    reseed(conflict.current);
  }

  /**
   * Keep mine: this draft saved over the version the refusal brought back, against that
   * version, which is still a precondition: a third save landing meanwhile is refused in
   * turn, and the notice comes back. The draft keeps whatever of theirs it never touched.
   */
  function keepOurs() {
    if (!conflict) return;
    const theirs = conflict.current;
    const id = conflict.id;
    const base = bases.current.get(id);
    if (!base) return;
    outbox?.resolveConflict(id);
    setConflict(null);
    // Diffed against the copy the draft came from (only what was typed here) and
    // preconditioned on theirs, so it lands on top of their version rather than over it.
    const definitions = liveFieldDefs();
    void actions.saveNote({ noteId: id, value: draftRef.current, base, against: theirs.updatedAt, definitions }).then(
      (outcome) => {
        if (outcome === 'queued') {
          // Theirs was another tab's save waiting in this device's outbox, and the
          // holder queued this draft put over it (`saveNote`): no answer reseeds the
          // editor, and the row keeps its date. So the same draft goes on screen here,
          // as the baseline, with theirs as the base, or the next keystroke would be
          // patched against the old base, where what theirs changed reads as unchanged
          // and drops out (review of #354).
          setBase(id, theirs);
          if (noteIdRef.current === id) showDraft(rebaseAfterAck(draftRef.current, seedFrom(base), theirs, definitions, editableFieldIdsRef.current));
          return;
        }
        if (typeof outcome !== 'object') return;
        setBase(id, outcome);
        queryClient.setQueryData(keys.note(id), outcome);
        if (noteIdRef.current === id) reseed(outcome, draftRef.current);
      },
      (err: unknown) => {
        if (api.isNoteChanged(err) && noteIdRef.current === id) setConflict({ id, current: err.current });
      },
    );
  }

  /*
     Coming back to the tab is the usual moment another device has saved this note: the
     phone was in use while the tab sat in the background. With nothing typed here since
     the last save, the server's copy simply replaces the draft, and the first keystroke
     is made on top of it rather than refused for having been made against the old one.

     Only when the draft is clean, and only if it is still clean when the answer arrives:
     typing that started during the fetch is left alone, and the precondition settles it
     at its save. A copy from the offline cache is not the server's answer and changes
     nothing. Refetching through the query keeps the cache in step either way.
  */
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  /** Nothing typed is waiting or failed: what every "is it safe to replace the draft" asks. */
  const isClean = () => saveStateRef.current === 'idle' || saveStateRef.current === 'saved';
  /*
     Coming back to the tab is the usual moment another device has saved this note: the
     phone was in use while the tab sat in the background. The library pulls the feed on
     the same event, and the queries follow the library, but a read of the copy is cheap
     and this is the one moment it should not wait for anything.
  */
  useEffect(() => {
    if (!editing) return;
    const onShow = () => {
      const clean = isClean();
      if (document.visibilityState === 'visible' && clean) void refetch();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, noteId]);
  useEffect(() => {
    if (!editing || !note || conflicted) return;
    const clean = isClean();
    const base = bases.current.get(noteId);
    /*
       Only ever forward, unless the library has started over since the base was taken. A
       copy older than the base is otherwise not another device's save: it is the row
       between a replayed write of our own ending and the feed delivering the server's
       copy, and taking it would reseed the editor with text already replaced. After a
       reset the older copy is the truth (the store was wound back) and the base is what
       is stale (`staleBases`). The reset is heard before the walk delivers that row,
       while the query still holds the copy the base was taken from, so a copy with the
       base's own date says nothing and leaves the flag standing; a different copy clears
       it when taken, and a library whole again clears it for a note the wind-back did not
       touch, which would otherwise stay suspect for good.
    */
    if (!base) return;
    const stale = staleBases.current.has(noteId);
    if (stale && note.updatedAt === base.updatedAt) {
      if (whole) staleBases.current.delete(noteId);
      return;
    }
    if (!stale && note.updatedAt <= base.updatedAt) return;
    /*
       Another device saved this note and the feed has brought its copy. With nothing
       typed here since the last save the copy simply replaces the draft, and the first
       keystroke is made on top of it rather than refused for having been made against
       the old one. Typing in progress is left alone: the precondition settles it at its
       save, and the notice if need be.
    */
    if (!clean) return;
    setBase(noteId, note);
    if (JSON.stringify(seedFrom(note)) !== JSON.stringify(draftRef.current)) {
      reseed(note, draftRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, noteId, note?.updatedAt, conflicted, whole]);

  /*
     The connection back: a save that failed for want of one (typing that landed in the
     moment before the editor locked) goes now rather than waiting for the next keystroke,
     which a locked editor could not have taken anyway.
  */
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) void flush();
    wasOffline.current = offline;
  }, [offline, flush]);

  /*
     Typing the autosave has not sent, a save in flight or one that failed and waits to
     be retried, and files still uploading all live in this page and nowhere else. While
     any of them is true, the update notice's Reload waits (`pageBusy` in `busy.ts`).
  */
  const unsent =
    saveState === 'dirty' || saveState === 'saving' || saveState === 'error' || saveState === 'conflict';
  useEffect(() => (unsent ? holdPage() : undefined), [unsent]);
  /*
     The uploads' hold is taken by the count itself, not by an effect on it, and the
     count is made once for the workspace, not per editor. The editor is rebuilt on a
     rich/source switch and remounted on a revision bump, and the uploads run on through
     both; a count kept by the editor went to zero at each, and the hold went with it
     (`PendingUploads` in attach.ts). They run on past this workspace too: back to the
     list mid-upload unmounts it, and an effect's cleanup would have let go of the page
     with the file still half-way to the server. So the hold lives with the count and is
     released only when the last upload lands, whatever is mounted by then.
  */
  const [pendingUploads] = useState(() => {
    let release: (() => void) | undefined;
    return new PendingUploads((count) => {
      if (count > 0) release ??= holdPage();
      else {
        release?.();
        release = undefined;
      }
    });
  });

  /*
     A field value the type cannot read yet (a number at "12.", a URL at "http://") is
     left out of the patch so the title and body typed beside it still save. The save then
     succeeds with that value held nowhere but the draft, and "Saved" over it is a word the
     user can act on: switch notes or close the tab and the half-typed value is gone.

     So the head keeps saying "Unsaved" until the value is one the field can hold. The
     state machine is left alone: the save did succeed, and failing it would put back the
     400 that took the body down with it.
  */
  const holdingField = editing && unstoreableFieldIds(draft, note, knownFieldDefs, editableFieldIds).length > 0;
  /*
     A save that failed because the connection went is not "Save failed" in red: nothing is
     wrong with the note, the typing is held, and it goes when the connection does. The
     banner has said why; this says what it means for this note.
  */
  const unsavedOffline = saveState === 'error' && offline;
  /*
     "Saved" is the local copy's word now, and it stays one word: the head has room for
     about that beside a title on a phone, and a sentence here shrank the title (a lesson
     learned twice). What the server has not heard of yet is said by a glyph beside the
     word while this note has an entry waiting in the outbox (the blink of a replay
     online, the whole stretch offline) with "Not synced yet" on hover or tap. The
     device's state is the banner's to say, and a sync that is stuck is the strip's
     (`SyncingLine`).
  */
  const saveLabel = unsavedOffline
    ? 'Not saved (offline)'
    : holdingField && saveState === 'saved'
      ? SAVE_LABEL.dirty
      : SAVE_LABEL[saveState];
  // Not `readOnly`: a lapsed plan locks the editor but keeps the entry the 402 refused
  // (MAK-108), and that entry is exactly what this glyph is for: the typing the server
  // has not heard of. Only the trash, whose notes have no draft, has nothing to say.
  const notSynced = !inTrash && sync.waiting.has(noteId);

  /**
   * Adds a definition to the note's notebook from the note itself. The definitions
   * refetch before this resolves so the new row is on screen when the form closes.
   */
  async function addField(input: { name: string; type: FieldType; options: string[] }) {
    if (!currentNotebook) return;
    await api.createNotebookField(currentNotebook.id, input);
    await queryClient.invalidateQueries({ queryKey: keys.notebookFields(currentNotebook.id) });
    void queryClient.invalidateQueries({ queryKey: keys.notebooks() });
  }

  /**
   * What the last Auto-fill press wrote, marked where it landed for a moment: the title,
   * the notebook, the tags it added and each field, lit in turn down the record and faded
   * back (`.filled` in the stylesheet). The snackbar names the changes in a sentence; this
   * shows where they are, so the eye goes to them and Undo has something visible to undo.
   * Cleared once the last mark has faded, so a later press starts its own.
   */
  const [filled, setFilled] = useState<AutofillChanges | null>(null);
  const marks = useMemo(() => filled && filledMarks(filled), [filled]);
  useEffect(() => {
    if (!marks) return;
    const timer = window.setTimeout(() => setFilled(null), FILLED_MS + marks.count * FILLED_STAGGER_MS);
    return () => window.clearTimeout(timer);
  }, [marks]);

  /**
   * The notebook and the tags as the first two rows of the property list, at every width.
   *
   * They used to be a row that opened a sheet holding them: a full-height modal surface
   * for a select and a chip, once the fields had left it, and a tap that bought nothing the
   * row had not already said. `FilingRows` is the shared drawing; the Android app's embed
   * draws the same rows.
   */
  const filingRows = !note ? null : (
    <FilingRows
      notebook={draft.notebook}
      notebooks={notebooks.data?.notebooks}
      tags={draft.tags}
      suggestions={tags.data?.map((t) => t.name) ?? []}
      readOnly={readOnly || frozen}
      tagColor={tagColor}
      onNotebook={(next) => setDraft((d) => ({ ...d, notebook: next }))}
      onTags={(next) => setDraft((d) => ({ ...d, tags: next }))}
      filled={marks ? { notebook: marks.notebook, tags: marks.tags } : undefined}
    />
  );

  /**
   * The note's fields, as a property list, above the body at every width.
   *
   * The fields are a list that is as much the note as its body is (a coupon's code, a
   * game's rating) and with the notebook and the tags as its first two rows (`lead`) it
   * is the whole of how the note is filed, the way Notion's page states its properties
   * before its text. They used to take a column of their own beside the note on a desktop,
   * so a long list never pushed the body down; the column scrolls as one document now, so
   * the list is simply the top of the note. A long one is limited to a share of the
   * column, in whole rows, with the rest a press away (`fields-clamp.ts`). A deliberate
   * trade, chosen over the sheet the fields used to share with the notebook picker: what
   * the sheet hid was the note's own data.
   */
  const fieldsBlock = (lead?: React.ReactNode) =>
    !note ? null : (
      <NoteFields
        lead={lead}
        definitions={fieldDefs.data}
        values={draft.fields}
        carried={note.fields ?? []}
        notebookId={currentNotebook?.id ?? null}
        readOnly={readOnly || frozen}
        filled={marks ? { ids: marks.fields, start: marks.fieldsAt } : undefined}
        onChange={(fieldId, value) =>
          setDraft((d) => ({ ...d, fields: { ...d.fields, [fieldId]: value } }))
        }
        onAddField={addField}
        manage={
          currentNotebook && (
            <Link
              to="/settings/notebooks/$notebookId"
              params={{ notebookId: currentNotebook.id }}
              className="link small note-fields-manage"
            >
              Manage fields
            </Link>
          )
        }
      />
  );

  async function removeNote() {
    await actions.trashNote(noteId);
    // The lists and counts follow the local copy; a search is the server's, so it is
    // asked again for a note that is no longer in it.
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    void navigate({ to: '/notes', search: (p) => p });
  }

  /**
   * Saves what is on screen first: the copy is made from the stored note, and the last
   * edit may still be inside the autosave's delay.
   */
  async function duplicateNote() {
    await flush();
    let copy;
    try {
      copy = await actions.duplicateNote(noteId);
    } catch (err) {
      // A copy past the free plan's count, refused on the device; its notice says so.
      if (isFreeNotesFull(err)) return showFreeNotesFull();
      throw err;
    }
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    // The copy is made without the files the plan's storage had no room for (MAK-108).
    if (copy.filesSkipped) setSnackbar({ message: `Copied without its files. ${copy.filesSkipped}`, tone: 'error' });
    void navigate({ to: '/notes/$noteId', params: { noteId: copy.id }, search: (p) => p });
  }

  /** The History sheet, and the ⋯ menu, which its desktop panel sits under however it was opened. */
  /*
     Open for a note, not open: Workspace is reused across notes, and an effect that closed
     the sheet when the note changed ran after the sheet's own, so for one commit the sheet
     was open on the new note and asked the server for its history, and for the old note's
     version by id. Compared here, it is shut in the very render the note changes.
  */
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const historyOpen = historyFor === noteId;
  /*
     The sheet is not in the page until History has been chosen once. It is opened on few
     notes and its dialog would otherwise sit, closed, in every one; kept mounted after
     that, so closing it is the sheet's own exit and not an unmount.
  */
  const [historyMounted, setHistoryMounted] = useState(false);
  /** The flush begun as the sheet opened, which its list waits on; see `HistorySheet`. */
  const historyFlush = useRef<Promise<unknown>>(Promise.resolve());
  const overflowSlot = useRef<HTMLSpanElement>(null);
  // And forgotten, so coming back to that note does not open it again.
  useEffect(() => setHistoryFor(null), [noteId]);

  /** From the ⋯ menu and from the date the note was last updated (`NoteDates`). */
  function openHistory() {
    historyFlush.current = flush();
    setHistoryMounted(true);
    setHistoryFor(noteId);
  }

  /**
   * The note on screen as the History sheet compares a version against it: the draft,
   * with each field value given the name and type that draw it. A definition this
   * session has loaded says those; a value carried from a notebook the note has left
   * says its own, as the property list draws it. An emptied value is no value, which is
   * how the save reads it. Called only while the sheet is open, since the sheet stays
   * mounted after its first opening and this would otherwise run on every keystroke;
   * the comparison it feeds is memoised by value, so a new object each render is fine.
   */
  function historyCurrent(): HistoryCurrent {
    const defs = new Map(knownFieldDefs.map((def) => [def.id, def]));
    const carried = new Map((note?.fields ?? []).map((v) => [v.fieldId, v]));
    return {
      title: draft.title,
      body: draft.body,
      notebook: draft.notebook === null ? null : { id: currentNotebook?.id, name: currentNotebook?.name ?? draft.notebook },
      tags: draft.tags,
      fields: Object.entries(draft.fields).flatMap(([fieldId, value]): PropValue[] => {
        if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) return [];
        const def = defs.get(fieldId);
        if (def) {
          return [{ fieldId, name: def.name, type: def.type, value, scale: def.scale, currency: def.currency, style: def.style, notebookId: def.notebookId }];
        }
        const was = carried.get(fieldId);
        return was ? [{ ...was, value }] : [];
      }),
    };
  }

  /*
     What the sheet is handed: the note while it is open, and afterwards the last note it
     was open on, not an empty one. The dialog fades out over a fifth of a second with
     the version still on its page, and compared against nothing it drew every tag as
     removed and the whole text as added for those frames.

     The ref is written during render on purpose. Moving the write into an effect would
     hand the sheet the previous render's note for one frame on every change, and the
     closing frame would be the empty one again. The write only repeats what this render
     computed, so a render React throws away leaves nothing wrong behind.
  */
  const historyLast = useRef<HistoryCurrent>(CLOSED_HISTORY);
  if (historyOpen) historyLast.current = historyCurrent();
  const historyShown = historyLast.current;

  /**
   * Saves what is on screen and says whether the server can be asked to replace it.
   *
   * The server keeps what a restore replaces, and it can only keep what it has: typing
   * that never left this tab would be replaced by the reseed that follows and exist
   * nowhere. So the draft is flushed, and the save has to have worked. `flush` reports
   * through the save state, which is a render behind it, hence the turn of the event
   * loop before it is read. A conflict waiting on a choice counts as unsaved even when
   * the state reads clean: the refusal comes from the outbox, after the save was taken
   * locally, and can arrive while the History sheet is already open.
   */
  async function savedFirst(id: string): Promise<boolean> {
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    if (outbox?.status().conflicts.has(id)) return false;
    return isClean();
  }

  /**
   * Puts a copy from the note's history back (MAK-119), then says so with an Undo.
   * Thrown errors are the sheet's to show: it stays open on them, with the copy still
   * in front of the person.
   */
  async function restoreFromHistory(revision: NoteRevisionSummary) {
    const id = noteId;
    if (!(await savedFirst(id))) {
      throw new Error('This note has changes that could not be saved, so nothing was restored.');
    }
    const flushed = draftRef.current;
    const { note: restored, kept, skipped } = await actions.restoreRevision(id, revision.id);
    // What the version held that no longer fits, said with the result either way.
    const except = skippedPhrase(skipped ?? []);
    /*
       The version was already what the note says: the one just restored, picked again,
       or the "Before a restore" copy of the text now on screen. Nothing was written and
       nothing kept, so there is nothing to undo, and "Restored" with an Undo would be
       an offer to reverse something else.
    */
    if (kept === null) {
      if (noteIdRef.current !== id) return;
      setHistoryFor(null);
      setSnackbar({
        // Names, no reasons: Changes gave each reason beside the thing itself. And not
        // "could not be put back": a value under a deleted field is in this list for
        // being left on the note, and the version never had it.
        message: except
          ? `Nothing to restore: the rest already matches, and ${except} ${skipped!.length === 1 ? 'stays' : 'stay'} as the note has it.`
          : 'That version is what the note already says.',
        tone: 'info',
        duration: except ? 8000 : 5000,
      });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['search'] });
    if (noteIdRef.current !== id) return;
    /*
       Only over the draft that was saved. Nothing holds the sheet open while the request
       is out (the platform's back gesture closes the dialog without asking) so the
       person can be typing again by the time it lands, and a reseed would drop what is
       still waiting for the autosave. That typing then saves against the note the restore
       replaced, and comes back as a conflict, the way `undoRestore` leaves it.
    */
    if (JSON.stringify(draftRef.current) === JSON.stringify(flushed)) reseed(restored);
    setHistoryFor(null);
    setSnackbar({
      message: `Restored the version from ${formatRevisionWhen(revision.createdAt, Date.now(), { inSentence: true })}${
        except ? `, except ${except}` : ''
      }`,
      tone: 'info',
      // Longer when there is an exception to read as well as an Undo to reach.
      duration: except ? 10_000 : 8000,
      action: { label: 'Undo', onClick: () => void undoRestore(id, kept, restored.updatedAt) },
    });
  }

  /**
   * Undo, on the snackbar a restore leaves: the copy the restore itself kept, put back,
   * and only if the note is still exactly as the restore left it.
   *
   * `keptId` is that copy, named by the server in the restore's own answer. It was
   * found before by reading the list back and matching a date, which cost a request and
   * rested on the copy's date equalling the note's: true, but nothing here should have
   * to know it. The server is asked to put it back only over a note still carrying the
   * date the restore gave it (`ifUpdatedAt`): the editor is live while the snackbar is
   * up, typing saved since leaves no copy of its own inside the window, and an Undo that
   * replaced it would be taking away text the person had just written. Typing not yet
   * saved is flushed first, which moves the date, so it is refused the same way rather
   * than overwritten by the reseed.
   *
   * And typing that starts after the flush, while the request below is out, is left
   * on screen: the draft is noted once flushed, and the note that comes back replaces it
   * only if it is still that draft. The undo has happened on the server by then, so the
   * typing's own save is made against the copy from before it and is refused, and the
   * conflict notice puts the two versions to the person. Locking the editor for the
   * second this takes was the alternative, and a note that stops taking keys with no
   * reason on screen is what the offline work moved away from.
   */
  async function undoRestore(id: string, keptId: number, restoredAt: number) {
    const changed = 'The note has changed since; open History to choose a version.';
    try {
      if (!(await savedFirst(id))) throw new Error('This note has changes that could not be saved, so nothing was undone.');
      const flushed = draftRef.current;
      const { note: back } = await actions.restoreRevision(id, keptId, { ifUpdatedAt: restoredAt });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      // By content, as the other reseeds compare: a letter typed and taken back is not typing.
      if (noteIdRef.current === id && JSON.stringify(draftRef.current) === JSON.stringify(flushed)) reseed(back);
    } catch (err) {
      if (noteIdRef.current !== id) return;
      // A 404 is the copy itself gone: the history was cleared while the snackbar was up.
      const message = api.isNoteChanged(err)
        ? changed
        : api.isStatus(err, 404)
          ? 'That version is no longer in the note’s history.'
          : api.errorText(err);
      setSnackbar({ message, tone: 'error' });
    }
  }

  /**
   * The addresses the draft's images are drawn from; what "Save web images" counts.
   * Read once typing has paused, as the attachments panel's "linked" set is, and
   * answered at once on a switch (`useSettledBody` says why). The draft itself is the
   * previous note's for the switch's first render, until the seeding effect runs
   * (`draftFor` says whose it is, as the panel's `body` prop reads it), so the note's
   * own body stands in meanwhile.
   */
  const liveBody = draftFor === noteId ? draft.body : (note?.body ?? '');
  const settledBody = useSettledBody(noteId, liveBody);
  const remoteImages = useMemo(() => remoteImageUrls(settledBody), [settledBody]);
  const draftBodyRef = useRef(draft.body);
  draftBodyRef.current = draft.body;
  /** What the last "Save web images" is doing or did, in the head where "Saved" goes. */
  const [webImagesStatus, setWebImagesStatus] = useState<string | null>(null);

  /** One web image into the note, for the toolbar on the picture. */
  async function saveRemoteImage(url: string): Promise<string> {
    const saved = await api.fetchWebImage(noteId, url);
    void queryClient.invalidateQueries({ queryKey: keys.attachments(noteId) });
    return saved.filename;
  }

  /**
   * Every web image in the note, in one pass.
   *
   * One request per address, in sequence, so a note with thirty pictures does not open
   * thirty fetches against one site at once. The body is rewritten once at the end from
   * the draft as it stands then, not as it stood when the pass began, so anything typed
   * meanwhile survives; an address the site refused keeps its web link, and the count
   * in the head says how many did.
   *
   * Workspace is reused across notes, and this pass outlives a switch the same way
   * Auto-fill's round trip does. `startedFor` is what keeps it honest: `draftBodyRef` is
   * the incoming note's after a switch, so rewriting from it would write the previous
   * note's localized links onto the one now open, and the status would land on it too.
   * Bail once `noteIdRef` has moved on. The images already fetched stay stored on the note
   * they belong to; coming back to it starts a new press, as with `runAutofill`.
   */
  async function saveWebImages() {
    const startedFor = noteId;
    await flush();
    if (noteIdRef.current !== startedFor) return;
    // From the same tree the relink below reads, so each address fetched is one it finds.
    const urls = webImageUrls(editorViewNow()?.state ?? markdownState(draftBodyRef.current));
    const stored = new Map<string, string>();
    let failed = 0;
    for (const [i, url] of urls.entries()) {
      if (noteIdRef.current !== startedFor) return;
      setWebImagesStatus(`Saving ${i + 1} of ${urls.length}…`);
      try {
        stored.set(url, (await api.fetchWebImage(startedFor, url)).filename);
      } catch {
        failed += 1;
      }
    }
    if (noteIdRef.current !== startedFor) return;
    if (stored.size > 0) {
      // Through the editor's syntax tree (`editor/links.ts`): a change to the open editor,
      // or to the draft when none is mounted.
      rewriteDocument(
        editorViewNow(),
        draftBodyRef.current,
        (state) => relinkWebImageChanges(state, (url) => stored.get(url) ?? null),
        rewriteBody,
      );
      void queryClient.invalidateQueries({ queryKey: keys.attachments(startedFor) });
    }
    // Short, because it sits beside the title, which a phone gives little room. A count
    // short of the total says a fetch failed; the picture that kept its web link is the
    // one still drawn from the web, with its save control still offered.
    const noun = (n: number) => `${n} image${n === 1 ? '' : 's'}`;
    setWebImagesStatus(
      failed === 0 ? `Saved ${noun(stored.size)}` : `Saved ${stored.size} of ${noun(urls.length)}`,
    );
    setTimeout(() => setWebImagesStatus(null), 5000);
  }

  function rewriteBody(nextBody: string) {
    setDraft((d) => ({ ...d, body: nextBody }));
    setEditorOverride({ noteId, body: nextBody });
    setEditorRevision((n) => n + 1);
  }

  /**
   * The draft as it stands, for auto-fill to plan against after its round trip: the plan
   * compares the suggestion with what is on screen when the answer arrives, not with
   * what was there when the button was pressed. That is a same-note comparison (the
   * user typing a title while Jev reads), not a licence to file the next note. `noteIdRef`
   * is what makes the distinction: after a switch, this draft is the incoming note's.
   */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const noteIdRef = useRef(noteId);
  noteIdRef.current = noteId;
  /**
   * The bottom-of-screen result of the last Auto-fill: what it filled, or why it couldn't.
   * A success carries an Undo and clears itself; an error stays until dismissed. Replaces
   * the header status line the result used to fade in beside the title. See `Snackbar`.
   */
  const [snackbar, setSnackbar] = useState<{
    message: string;
    tone: 'info' | 'error';
    action?: { label: string; onClick: () => void };
    duration?: number;
  } | null>(null);
  const [autofilling, setAutofilling] = useState(false);
  /** Changes that would replace something already set, waiting to be confirmed. */
  const [autofillReplace, setAutofillReplace] = useState<AutofillChanges | null>(null);
  /**
   * The first press on this device asks before it sends (MAK-225): see `autofill-notice.ts`
   * for why, and `AutofillNotice` below for what it says. True while the question is up;
   * the press it holds runs from its confirm.
   */
  const [autofillNotice, setAutofillNotice] = useState(false);
  /**
   * Set when the last Auto-fill told us (and it tells only an operator) that the title
   * model rejected its key. A standing fault, not a passing one, so it holds as a
   * dismissible notice rather than a status that fades, until the operator dismisses it or
   * leaves the note. See the server's `lib/autofill.ts` and `titleModel`.
   */
  const [titleModelFault, setTitleModelFault] = useState(false);

  /*
     A round trip outlives a note switch: Workspace is reused, the same way autosave is.
     Drop the in-flight head UI here so a "Reading…", a replace confirm, or a "Saving…"
     from the previous note cannot sit on this one. The requests themselves are left to
     finish; wasting one is cheaper than landing it on the wrong note, which `runAutofill`
     and `saveWebImages` both now refuse once `noteIdRef` has moved on.
  */
  useEffect(() => {
    setAutofilling(false);
    setAutofillReplace(null);
    setAutofillNotice(false);
    setSnackbar(null);
    setTitleModelFault(false);
    setWebImagesStatus(null);
    setFilled(null);
  }, [noteId]);

  /**
   * A success snackbar that clears itself after a few seconds, with an optional Undo.
   *
   * Always on the timer, even when the line names a file Auto-fill couldn't read, which
   * would otherwise deserve to stay up the way the same news does as an error. The Undo is
   * why: it puts back the whole draft as it stood before the fill, so an Undo left on
   * screen would also take back everything typed since. Keeping the line and dropping the
   * Undo at the five seconds would need a second timer; not worth it for one line.
   */
  function showFillResult(message: string, action?: { label: string; onClick: () => void }) {
    setSnackbar({ message, tone: 'info', action, duration: 5000 });
  }

  /**
   * Fills in the note's filing from what it says: see `autofill.ts` for the rule, and the
   * API's `lib/autofill.ts` for what is read. The draft is flushed first so the server
   * reads the note as it is on screen, and the suggestion's definitions are remembered
   * before its values land, so the patch can encode a value for a notebook whose fields
   * this session has not loaded yet, the same gap `rememberFieldDefs` closes for a
   * typed value.
   */
  /**
   * The button's handler. The first press on this device stops at the notice and sends
   * nothing; its confirm marks the device told and runs the press proper. A press that
   * cancels there is not remembered, so the next one asks again: the notice is the
   * question, and declining it is not the answer.
   */
  function pressAutofill() {
    if (!autofillExplained()) {
      setAutofillNotice(true);
      return;
    }
    void runAutofill();
  }

  async function runAutofill() {
    const startedFor = noteId;
    setAutofilling(true);
    setAutofillReplace(null);
    setFilled(null);
    // The press is its own progress now: the button goes busy; the last result, if one is
    // still up, clears so it can't be mistaken for this press's answer.
    setSnackbar(null);
    try {
      await flush();
      // Left this note during the flush: don't spend a Jev round-trip on a note that
      // is no longer open. Coming back to it starts a new press.
      if (noteIdRef.current !== startedFor) return;
      /*
         The note's files, beside the suggestion rather than after it, so a title that is
         only a file's name is filled over instead of offered (`isPlaceholderTitle`). The
         attachments panel has usually loaded them already, so this is the cache; a list
         that fails to load costs only that: the title is offered, as it was before.
      */
      const [suggestion, files] = await Promise.all([
        api.autofillNote(startedFor),
        queryClient.ensureQueryData(attachmentsQuery(startedFor)).catch(() => []),
      ]);
      if (noteIdRef.current !== startedFor) return;
      // Set only for an operator, and only when the title model rejected its key; a
      // standing notice, separate from the snackbar, so it survives the fill's success.
      setTitleModelFault(suggestion.titleModel === 'auth-failed');
      for (const { field } of suggestion.fields) seenFieldDefs.current.set(field.id, field);
      const plan = planAutofill(
        draftRef.current,
        suggestion,
        files.map((f) => f.filename),
      );
      /*
         A file this press had no text for, named so the person knows which. It said "a
         file is still being read", which promised a read in progress where there was
         none (a deployed server reads the note's files before it answers, so a file
         still pending is usually one whose read failed) and gave no file to look at.
         See `NothingToRead` for the cases where "couldn't read" means something milder.
      */
      const { pending } = suggestion.read;
      const unread = pending.length === 0 ? '' : `; couldn't read ${unreadFiles(pending)}`;
      if (isEmptyChanges(plan.fill)) {
        showFillResult(`Nothing empty to fill in${unread}`);
      } else {
        // The draft as it stood, captured before the fill lands, so Undo is one assignment
        // back to it: `applyAutofill` returns a new object and never touches this one.
        const before = draftRef.current;
        setDraft((d) => applyAutofill(d, plan.fill));
        setFilled(plan.fill);
        showFillResult(`Filled in ${describeChanges(plan.fill)}${unread}`, {
          label: 'Undo',
          onClick: () => {
            setFilled(null);
            setDraft(before);
          },
        });
      }
      if (!isEmptyChanges(plan.replace)) setAutofillReplace(plan.replace);
    } catch (err) {
      if (noteIdRef.current !== startedFor) return;
      // The server's own sentence, without the status it arrives prefixed with: "422:
      // Nothing to read yet…" is not what a person wants to read. A failure stays until
      // dismissed rather than fading (no `duration`).
      setSnackbar({ message: api.errorText(err), tone: 'error' });
    } finally {
      if (noteIdRef.current === startedFor) setAutofilling(false);
    }
  }

  /**
   * A note id can arrive from a shared link or a reload long after the note was deleted,
   * so a failure here is expected rather than exceptional. The id deliberately stays in
   * the URL so the link remains copyable and retryable; this explains what happened
   * instead. A 404 and a transport failure need different words and different recovery.
   */
  if (error) {
    const missing = isStatus(error, 404);
    /*
       A third case: no connection, and no copy of this note on the device, because it was
       never opened here. Not a failure (muted, like the 404) and no Retry, since the
       note loads by itself when the connection returns (`connectivity.ts` refetches what
       is on screen).
    */
    const unavailable = isOfflineError(error);
    return (
      <section className="workspace workspace-failed">
        {/*
            The way back, which this branch used to leave out.

            It returned an error card and nothing else, on the reasoning that the topbar
            above it already offered a way out. Below the breakpoint that topbar is hidden
            (and above it the rail has taken its place), so on a phone this state had no
            route anywhere except the "Clear" link in
            the card, and "Clear" reads as dismissing a message, not as leaving the view.

            The same row the loaded note draws, minus the controls that need a note to act
            on. `backTo` is carried so a trashed note that fails to load returns to the
            trash rather than the note list.
        */}
        <div className="workspace-head workspace-error-head">
          <div className="workspace-title-row">
            <Link
              to={backTo}
              search={(p) => p}
              replace
              onClick={onBackArrowClick(router, backTo)}
              className="view-back"
              aria-label="Back to notes"
            >
              <BackArrow />
            </Link>
          </div>
          {/* The loaded note's ✕, in the corner it has there. A note that failed to load
              beside a table holds half the window like any other, and one that is not on
              this device yet offers neither Clear nor Retry, so without this the table
              only came back whole through the browser's Back. */}
          <NoteClose backTo={backTo} />
        </div>

        <div className="workspace-error">
          <p className={missing || unavailable ? 'muted' : 'bad'}>
            {missing
              ? "That note doesn't exist, or was deleted."
              : unavailable
                ? "This note isn't on this device yet. It will be once your notes have finished copying here."
                : `Couldn't load that note. ${(error as Error).message}`}
          </p>
          {unavailable ? null : missing ? (
            // Where the back arrow goes, not always the note list: a note deleted forever
            // from another tab, then picked here, should leave the trash open behind it.
            <Button
              variant="secondary"
              onClick={() => void navigate({ to: backTo, search: (p) => p })}
            >
              Clear
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void refetch()}>
              Retry
            </Button>
          )}
        </div>
      </section>
    );
  }

  if (!note) {
    return (
      <section className="workspace">
        <p className="muted placeholder">Loading…</p>
      </section>
    );
  }

  /*
     What the chosen view means for the panes.

     Two derived booleans rather than three branches at each use: the rendered pane is on
     in `preview` and in a split `source`, and the second track only exists in the latter.
     `isMobile` gates the split because the pane row has no room for two below the
     breakpoint: the preference stays set, it simply does not apply here.
  */
  const showSplit = noteView === 'source' && splitPreview && !isMobile;
  const showPreviewPane = noteView === 'preview' || showSplit;

  return (
    <section className="workspace">
      {/*
          One column at every width: the note, with its property list above the body.

          The fields used to have a column of their own beside the note on a desktop, so a
          long list never pushed the body down, and that put the notebook and tags in one
          place, the fields in another, and the two drawn differently from the phone. The
          column scrolls as one document now, under a title that stays, so the list is
          simply the top of the note the way Notion pins a page's properties, and one
          layout serves every width.
      */}
      <div
        className="workspace-main"
        ref={columnRef}
        /*
            How much of the screen the keyboard is covering, for the stylesheet.

            On a phone this column is the note's one scroll region, and a keyboard covers
            the bottom of it: without room past the last line, the end of a note can never
            be scrolled up above the keys. The phone rules pad the column's bottom by this
            much, so the whole note stays reachable while typing. `useKeyboardInset`
            reads 0 wherever there is no keyboard, so the padding costs nothing then.
        */
        style={{ '--keyboard-inset': `${keyboardInset}px` } as React.CSSProperties}
        /*
            A press on the blank column under the note writes at its bottom, the way a
            press below the last line of a page does in any editor. On a phone that blank
            is most of the screen under a short note, and it is where a thumb goes to add
            to it; it is the column's, not the editor's, so the press used to do nothing.
            Only the column itself (never a press that landed on something inside it)
            and only below the editor's bottom edge, across the column's whole width:
            the margins beside the note's text stay inert, the space under it does not.
        */
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget || e.button !== 0 || !editorView || noteView === 'preview') return;
          // A modified press is a selection gesture, as it is to `tapBelowPicture`.
          if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          // The column is the scroll region, so its own scrollbar is part of this element:
          // a press on the track below the note is scrolling, not writing.
          const column = e.currentTarget;
          if (e.clientX >= column.getBoundingClientRect().left + column.clientLeft + column.clientWidth) return;
          if (e.clientY <= editorView.dom.getBoundingClientRect().bottom) return;
          e.preventDefault();
          caretBelowEnd(editorView);
        }}
      >
      {/*
          Two rows on a phone, one on a desktop.

          The single flex row squeezed the title to a few characters ("2026-03-25 - P"),
          because the actions sat beside it with `white-space: nowrap`. A note's title is
          the thing you need to confirm you opened the right note, so below the breakpoint
          it gets the full width and what is left of the controls sits at its right end.
      */}
      <div className="workspace-head">
        <div className="workspace-title-row">
          {/*
              The way back to the list on a phone, where the sidebar is off screen rather
              than merely narrow. Rendered at every width and hidden by CSS above the
              breakpoint: making it conditional would change the tree on resize, and the
              editor below is an uncontrolled CodeMirror view that must not be rebuilt.

              `search` is carried rather than dropped: going back to an unfiltered list
              from a note you reached through a tag is the same trap `newNote` guards.

              Back through the history when the list is the page behind the note, which
              it is whenever the note was opened from it (`goBackToList`). It used to open
              the list as a new page on top, so a swipe back or Android's Back right after
              it reopened the note the arrow had just left. Where something else is behind
              (a link from another note, a notification), the link replaces the note with
              the list instead, so Back from there still never lands on the note.
          */}
          <Link
            to={backTo}
            search={(p) => p}
            replace
            onClick={onBackArrowClick(router, backTo)}
            className="view-back"
            aria-label="Back to notes"
          >
            <BackArrow />
          </Link>
          {/*
              Enter hands the note over to the body, and is the only way there from this
              field without reaching for the mouse.

              Tab cannot be it. The save state, the ⋯ menu and the toolbar's twelve
              controls all sit between this field and the editor in the DOM, so Tab is
              several presses from the text, and it is also how those controls are reached
              on purpose, which taking it would cost.

              The same move the sidebar's Enter makes, through the same registration, so
              the caret lands at the end of the document in both cases rather than at the
              end from the list and the start from here.
          */}
          <input
            ref={titleRef}
            className={marks?.title === undefined ? 'title-input' : 'title-input filled-title'}
            style={filledStyle(marks?.title)}
            value={draft.title}
            placeholder="Untitled"
            readOnly={readOnly || frozen}
            onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              focusEditor();
            }}
          />
        </div>

        <div className="workspace-actions">
          {/* Cut with an ellipsis before the title is, and carried whole in the tooltip;
              see `.workspace-status`. The `title` is on the words, not the row: on the row
              it reached the not-synced cloud beside them too, and resting there showed
              "Not synced yet" and then, a second later, "Saved". */}
          <span
            className={`workspace-status ${(saveState === 'error' && !unsavedOffline) || saveState === 'conflict' ? 'bad' : 'muted'} small`}
          >
            <span className="workspace-status-text" title={webImagesStatus ?? saveLabel}>
              {readOnly ? (inTrash ? 'In trash' : 'Read-only') : (webImagesStatus ?? saveLabel)}
            </span>
            {notSynced && <NotSyncedMark />}
          </span>

          {/*
              Auto-fill: the one action promoted out of the ⋯ below, because it is the
              reason a scanned note gets opened at all (the scanner made the note, and
              filing it is the next thing) and a control reached through a menu is one
              nobody learns is there. Quiet, so it does not outrank the title beside it,
              and only where the instance can answer (`config.autofill`); a trashed note
              has no filing to fill. Below the breakpoint the label goes and the sparkle
              stays, a 44px target, so the title keeps its line.
          */}
          {!readOnly && config.data?.autofill && (
            <Button
              variant="quiet"
              size="small"
              className={`autofill-btn${autofilling ? ' busy' : ''}`}
              // Disabled rather than withdrawn offline, so the title beside it does not
              // widen when the connection drops and narrow when it returns.
              disabled={autofilling || frozen || offline}
              aria-label={autofilling ? 'Reading…' : 'Auto-fill'}
              // The tip leads with the model, so that a press is never the first word of
              // it: the notice below says it once, the tip says it every time.
              tip={
                offline
                  ? 'Auto-fill needs a connection'
                  : 'Use AI to fill in the title, notebook, tags and fields from what the note and its files say'
              }
              onClick={pressAutofill}
            >
              <AutofillIcon />
              {/* The press carries its own progress: the sparkle spins and the label says
                  what it is doing, so the result no longer needs a "Reading…" in the head. */}
              <span className="autofill-label">{autofilling ? 'Reading…' : 'Auto-fill'}</span>
            </Button>
          )}

          {/*
              Everything that acts on the note as an object, at every width.

              These used to be promoted to buttons here on a desktop and duplicated into
              the menu on a phone, which meant declaring each one twice and letting the
              head's contents change at the breakpoint. Grouping by what an action acts on
              rather than by how often it is used settles it without a width: the views
              moved to the toolbar, over the panes they change, and what is left is the
              note itself, so the head needs no buttons at all.

              Delete sits behind the ⋯ rather than beside the title on purpose. It is one
              of two irreversible things in the app, and a destructive control a single
              click from the title, a few pixels from the menu it now shares, is a misclick
              waiting to happen. Opening a menu to reach it is the deliberate second step
              that a confirmation dialog alone was carrying.
          */}
          {/* A trashed note has neither action, and a ⋯ that opens an empty box is worse
              than no ⋯, so the trigger goes with its contents. */}
          {!inTrash && (
            <span className="overflow-slot" ref={overflowSlot}>
              <OverflowMenu
                label="More actions"
                // Every item here needs the server. Faded, not withdrawn, for the reason
                // Auto-fill is.
                disabled={offline}
                tip={offline ? 'Not available offline' : undefined}
                items={[
                  // Only when there is something to save; the count says how much. Not
                  // for a lapsed account, nor Duplicate or History below: each is a write.
                  ...(remoteImages.length > 0 && !planInactive
                    ? [
                        {
                          label: `Save ${remoteImages.length} web image${remoteImages.length === 1 ? '' : 's'}`,
                          onSelect: () => void saveWebImages(),
                        },
                      ]
                    : []),
                  ...(planInactive ? [] : [{ label: 'Duplicate', onSelect: () => void duplicateNote() }]),
                  { label: 'Download', href: api.noteDownloadUrl(noteId) },
                  /*
                     Earlier versions of the note's text, and a way back to one. Beside
                     Delete on purpose: the two are how a note is lost and how it is got
                     back. Not while a conflict waits on a choice: a restore would be a
                     third version arriving in the middle of choosing between two. The
                     draft is flushed as the sheet opens, so by the time a version is
                     picked the server already has what is on screen.
                  */
                  {
                    label: 'History',
                    disabled: frozen,
                    onSelect: openHistory,
                  },
                  {
                    label: 'Delete',
                    tone: 'danger' as const,
                    onSelect: () => void removeNote(),
                  },
                ]}
              />
            </span>
          )}

          {/*
              Closes the note where the list beside it is a table or the cards, which
              then take the whole window back. Without it the only way there was the
              browser's Back, once for every note looked at on the way: five rows read
              in a table was six presses to see the table whole again.

              The phone's arrow again, drawn for a panel: the same link, the same
              `onBackArrowClick`, so one press reaches the list however many notes were
              opened since it was last on screen, and Back from there never lands on
              the note just closed. A cross at the panel's outer corner rather than the
              arrow shown at this width too: beside a list that is still on screen an
              arrow next to the title reads as "the previous note", and the note here
              is a panel to dismiss, not a page to go back from.

              Hidden by the stylesheet everywhere else (`.note-close`), for `.view-back`'s
              reason: beside the plain list, closing would trade the note for a pane
              that says "Select a note", and on a phone the arrow is already the way.
              Last in the row, past the ⋯, so nothing else in the head moves when it
              comes and goes with the view.
          */}
          <NoteClose backTo={backTo} />
        </div>
      </div>

      {/* Not for the trash, whose menu has no History. A lapsed plan keeps it: reading a
          version is a read and clearing the history is a delete, both of which the plan
          promises; only Restore writes, and the sheet fades that one with the reason. */}
      {!inTrash && historyMounted && (
        <HistorySheet
          open={historyOpen}
          onClose={() => setHistoryFor(null)}
          noteId={noteId}
          anchor={overflowSlot}
          saved={() => historyFlush.current}
          onRestore={restoreFromHistory}
          current={historyShown}
          lapsed={planInactive}
        />
      )}

      {/*
          A save this note refused because another device saved it first (MAK-113). Under
          the head, where the save state reports, and inline rather than a dialog: the
          typing it is about stays on screen, locked, to be read before choosing, and a
          modal would cover exactly that. No dismiss: the typing exists nowhere but here
          until one of the two is chosen, and closing the question would leave it so.

          Neither action is filled: each throws a version away, and which one is right
          depends on what was typed where, which only the person knows. The sentence names
          what each costs so the buttons can stay two words.
      */}
      {conflicted && (
        <div ref={conflictNotice} className="conflict-notice" role="alert">
          <p>
            <strong>This note changed on another device.</strong>{' '}
            <span className="muted">
              Reload shows that version and drops what you typed here. Keep mine saves yours
              over it.
            </span>
          </p>
          <div className="conflict-notice-actions">
            <Button size="small" disabled={saveState === 'saving'} onClick={takeTheirs}>
              Reload
            </Button>
            <Button size="small" disabled={saveState === 'saving'} onClick={keepOurs}>
              {saveState === 'saving' ? 'Saving…' : 'Keep mine'}
            </Button>
          </div>
        </div>
      )}

      {/*
          Operator-only: the title model rejected its key. Shown only to whoever runs the
          instance (the server gates the signal), because it names a secret only they can
          replace, and left to the status line it would fade as if it were nothing. A note
          filed on a misconfigured instance still fills everything else and reads normally
          for everyone else: this is the one person who can fix it, told plainly.
      */}
      {titleModelFault && (
        <div className="operator-notice" role="status">
          <span>
            Auto-fill couldn’t reach the title model: it rejected the API key. Check{' '}
            <code>ANTHROPIC_API_KEY</code> on this instance. Filing still works; titles fall
            back to a line from the note.
          </span>
          <Button
            variant="quiet"
            size="small"
            aria-label="Dismiss"
            onClick={() => setTitleModelFault(false)}
          >
            Dismiss
          </Button>
        </div>
      )}

      {/*
          The first press's question (MAK-225), where the replace confirm appears so a
          second press lands its question in the same place as the first. Inline, as every
          confirm here is: it is about this note, and what it describes sending is on the
          screen behind it. Green-bordered, since what it offers is safe, and worded as
          what happens, not as a warning: the point is that the person knows, not that
          they are put off. It names each service that receives the note, as the privacy
          policy does, and only the ones this instance has keys for. The two are kept
          apart because they receive different things: TypeSafe only ever gets text, and
          Anthropic gets the files themselves (a picture, a scan whose text layer came up
          empty), which "the text of its files" would have hidden.
      */}
      {autofillNotice && (
        <Confirm
          label="Confirm sending the note to an AI model"
          question={<>Send this note to an AI model to fill it in?</>}
          detail={
            <>
              Auto-fill sends the note&apos;s title and text, the text of its files, and your
              notebook, tag and field names with a few titles from each to TypeSafe, whose model
              picks where the note belongs and what its fields say.
              {config.data?.llm && (
                <>
                  {' '}
                  Pictures and scans with no text yet go to Anthropic as files for its model to
                  read.
                </>
              )}{' '}
              {config.data?.llm ? 'Neither trains' : 'It does not train'} on what it receives, and
              nothing is sent until you press Auto-fill.
              {config.data?.legal && (
                <>
                  {' '}
                  <LegalLink href={config.data.legal.privacy}>The privacy policy</LegalLink> has the
                  details.
                </>
              )}{' '}
              You won&apos;t be asked again on this device.
            </>
          }
          actions={[
            {
              label: 'Fill in',
              tone: 'primary',
              onConfirm: () => {
                markAutofillExplained();
                setAutofillNotice(false);
                void runAutofill();
              },
            },
          ]}
          onCancel={() => setAutofillNotice(false)}
        />
      )}

      {/*
          Auto-fill's offer to replace what is already set: the warning the issue asked
          for, as an inline confirm above the list it would change, so the values it
          would replace are on screen while deciding. Applied as one: the fields that
          come with a move mean nothing without it. `Confirm` is for what cannot be
          undone, and overwriting a title someone typed is exactly that.
      */}
      {autofillReplace && (
        <Confirm
          label="Confirm replacing the note's filing"
          question={<>Also replace {describeChanges(autofillReplace)}?</>}
          detail={[
            ...(autofillReplace.title !== undefined ? [`Title: ${autofillReplace.title}`] : []),
            ...(autofillReplace.notebook !== undefined ? [`Notebook: ${autofillReplace.notebook}`] : []),
            ...autofillReplace.fields.map(
              ({ def, value }) => `${def.name}: ${formatFieldValue(def.type, value, def.scale, def.currency, def.style)}`,
            ),
          ].join(' · ')}
          actions={[
            {
              label: 'Replace',
              tone: 'primary',
              onConfirm: () => {
                const changes = autofillReplace;
                const before = draftRef.current;
                setDraft((d) => applyAutofill(d, changes));
                setAutofillReplace(null);
                setFilled(changes);
                showFillResult(`Replaced ${describeChanges(changes)}`, {
                  label: 'Undo',
                  onClick: () => {
                    setFilled(null);
                    setDraft(before);
                  },
                });
              },
            },
          ]}
          onCancel={() => setAutofillReplace(null)}
        />
      )}

      {/* Auto-fill's result: fixed to the bottom of the screen, not the header. */}
      {snackbar && (
        <Snackbar
          message={snackbar.message}
          tone={snackbar.tone}
          action={snackbar.action}
          duration={snackbar.duration}
          onDismiss={() => setSnackbar(null)}
        />
      )}

      <NoteDates
        createdAt={note.createdAt}
        updatedAt={note.updatedAt}
        // Online too a save waits for a moment, and saying so would flicker the line at
        // every pause in the typing; the glyph beside "Saved" has that.
        updatedOffline={offline && notSynced}
        // Withheld wherever the ⋯ menu's History is absent, faded or out of reach.
        onOpenHistory={inTrash || offline || frozen ? undefined : openHistory}
      />

      {/*
          The note's filing: the notebook, its tags, and the notebook's own fields, as one
          property list above the body.

          The same list at every width (the notebook and the tags as its first two rows,
          the fields after them) because it is one record, and a desktop that drew the
          first two as a row of pickers and the rest in a column beside the note was the
          same record in two hands. The column scrolls as a document (see `.workspace-main`),
          so the list is the top of the note, open at every width, and takes the height it
          needs up to a share of the column: past that it ends after a whole row and says
          how many more there are (`fields-clamp.ts`), at every width alike, by the
          person's choice per notebook. It was briefly folded closed between the phone
          and the full desktop, a habit left over from when the fields had a column of
          their own that a 960px screen could not spare; above the body the list costs
          only height, which the phone spends without complaint, and a fold at one width
          alone read as a glitch.

          There used to be a sheet here on a phone, opened from a row that stated the
          filing. It earned its place holding six controls; once the fields moved onto the
          page it held two, and a modal surface for two controls the row already showed
          was ceremony. Not the overflow menu, at any width: this is what the note *is*,
          and in an archive this size tags are how anything gets found again.
      */}
      <div className="fields-inline">{fieldsBlock(filingRows)}</div>

      {!inTrash && (
        <Attachments
          noteId={note.id}
          /*
             The saved body until the draft is this note's. The draft is seeded in an
             effect, so the first render of a note hands down the previous note's text
             (or the empty initial draft) and every file looks unlinked for a frame. The
             panel latches open on unlinked files (`hadUnlinked`), so that one frame left
             every note with files opening expanded (MAK-149).
          */
          body={draftFor === note.id ? draft.body : note.body}
          editorViewNow={editorViewNow}
          onBodyRewrite={rewriteBody}
          readOnly={frozen}
          lapsed={planInactive}
        />
      )}

      <EditorToolbar
        view={editorView}
        /*
            Docked for the whole of a phone's note view, not only while the editor holds
            the caret.

            Keying this on focus made the bar jump: tapping the filing disclosure (or
            anything else that takes focus off the editor) undocked it mid-interaction,
            so it dropped out of the bottom of the screen and reappeared underneath a
            block that had just grown taller. The keyboard inset already handles the only
            thing focus was standing in for, which is where the bar sits when a keyboard
            is open, so the bar can simply stay put.
        */
        docked={isMobile}
        keyboardInset={keyboardInset}
        readOnly={readOnly || frozen}
        noteView={{
          current: noteView,
          onChange: setNoteView,
          // Withheld on a phone, where there is no room for a second pane. The preference
          // itself is left alone rather than forced off: a phone should not silently
          // rewrite what the same account chose on a desktop.
          split: isMobile
            ? undefined
            : { on: splitPreview, onToggle: () => setSplitPreview((v) => !v) },
        }}
      />

      {/*
          One pane, or two when the source view has its preview beside it.

          `split` is the only modifier left here. What used to also need a `mobile-preview`
          class (a phone showing the second pane instead of the first) is now just
          `noteView === 'preview'`, which renders one pane at every width and needs no CSS
          to swap anything.
      */}
      <div
        className={[
          'panes',
          showSplit ? 'split' : '',
          // Hides the editor box without unmounting it; see the pane comment below.
          noteView === 'preview' ? 'reading' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={{ '--editor-fraction': fraction } as React.CSSProperties}
        ref={panesRef}
      >
        {/*
            Mounted in every view, including preview.

            Not conditional, because this is an uncontrolled CodeMirror view: unmounting it
            to show the preview and remounting it on the way back would throw away the undo
            history and the cursor, so switching views twice would cost you your place. The
            preview view hides the box in CSS instead (see `.panes.reading`).
        */}
        <div className="pane editor-pane">
          <Editor
            key={`${note.id}-${editorRevision}`}
            noteId={note.id}
            initialValue={editorOverride?.noteId === note.id ? editorOverride.body : note.body}
            readOnly={readOnly || frozen}
            // So rich mode draws a viewer for an imported PDF whose name lacks the
            // extension, the same as the preview pane does.
            pdfFilenames={pdfFilenames}
            attachmentFilenames={attachmentFilenames}
            onChange={(body) => setDraft((d) => ({ ...d, body }))}
            // No uploader on a read-only note: its autosave is off, so a dropped file
            // would be stored with a link that is never saved: a blob nobody can see.
            onUpload={
              readOnly
                ? undefined
                : async (file) => {
                    // Through the actions: with no connection the file is kept on the
                    // device and uploaded from the outbox, and the path is good at once.
                    const uploaded = await actions.uploadFile(note.id, file);
                    void queryClient.invalidateQueries({ queryKey: keys.attachments(note.id) });
                    // Searchable now, from the bytes in hand, not on some later pass. A
                    // file that was queued says `server` and is read when it uploads.
                    indexUploadedFile(note.id, uploaded, file);
                    return uploaded.path;
                  }
            }
            onCopyAttachments={
              readOnly
                ? undefined
                : async (from, filenames, move) => {
                    const { files } = await api.copyAttachments(note.id, { from, filenames, move });
                    void queryClient.invalidateQueries({ queryKey: keys.attachments(note.id) });
                    // A move changed the source note's list too.
                    if (move) void queryClient.invalidateQueries({ queryKey: keys.attachments(from) });
                    return new Map(files.map((f) => [f.from, f.filename]));
                  }
            }
            pendingUploads={pendingUploads}
            onSaveRemoteImage={readOnly ? undefined : saveRemoteImage}
            onDeleteAttachment={
              readOnly
                ? undefined
                : async (filename) => {
                    const startedFor = note.id;
                    // The same rule as the panel's Delete: a picture added offline has not
                    // reached the server, so deleting it there would fail.
                    await actions.deleteOrCancelAttachment(startedFor, filename);
                    void queryClient.invalidateQueries({ queryKey: keys.attachments(startedFor) });
                    /*
                       The file is gone, so every link to it goes, as the panel's Delete
                       does: not only the widget's own, which the widget used to remove
                       itself. Into the editor that is open when the delete lands, which
                       the widget cannot reach (`deleteStored` in `rich-markdown.ts` says
                       why), or into the draft when none is mounted; and into neither
                       once the open note has changed, since the draft is then the next
                       note's. The same step as the panel's Delete, out of the undo
                       history for the reason given on it.
                    */
                    if (noteIdRef.current !== startedFor) return;
                    dropAttachmentLinks(editorViewNow(), draftBodyRef.current, filename, rewriteBody);
                  }
            }
            pathOpener={pathOpener}
            rich={noteView === 'rich'}
            /*
               Stands down for a note that was just created: the title has the caret, and
               an editor grabbing it on mount would take it straight back.

               And on a touch device, for every note. Taking focus there raises the keyboard
               over half the screen before anything has been tapped, so opening a note to
               read one costs a dismissal first, and the note is half hidden while you do
               it. Every notes app worth copying opens an existing note reading; the
               keyboard is the reader's decision, and the body is one tap away. A new note
               is the exception that is already handled above: it was created to be typed
               into, and its caret goes to the title.
            */
            autoFocus={!cameFromList && !isNewNote && !touch}
            // The way out of the editor, and the counterpart to the list's Enter.
            onEscape={focusActiveListItem}
            onViewReady={announceView}
            /*
               The view open when an extension's round trip lands: this ref outlives the
               remount a revision bump is, which the editor's own cannot (`liveViewNow`
               in `Editor.tsx`). Guarded by note, as `saveWebImages` is: after a switch
               the ref holds the next note's view, and a web image relinked by its
               address or a paste's links from the same source would be written into
               the wrong note. An old instance's getter answers null then, which the
               extensions take as nowhere to write, and the write is dropped.
            */
            liveView={() => (noteIdRef.current === note.id ? editorViewNow() : null)}
          />
        </div>
        {showSplit && (
          <ResizeHandle
            label="Resize preview"
            containerRef={panesRef}
            /**
             * Same channel correction as the sidebar, expressed as a fraction.
             *
             * The editor track ends a gap before the handle renders, so the pointer's
             * position is a gap further right than the fraction it should produce.
             * Dividing by the row width turns the pixel correction into the 0–1 unit the
             * split is stored in.
             */
            toValue={(clientX, rect, gap) => (clientX - rect.left - gap) / rect.width}
            value={fraction}
            min={EDITOR_MIN}
            max={EDITOR_MAX}
            step={0.02}
            defaultValue={EDITOR_DEFAULT}
            // A 0–1 value rounds to 0 or 1 and announces uselessly, so the percentage is
            // what reaches assistive tech.
            toAriaValue={(v) => Math.round(v * 100)}
            valueText={`${Math.round(fraction * 100)}% editor`}
            onResize={(next) => setFraction(clamp(next, EDITOR_MIN, EDITOR_MAX))}
            onCommit={(next) => setStoredFraction(clamp(next, EDITOR_MIN, EDITOR_MAX))}
          />
        )}
        {showPreviewPane && (
          <div className="pane preview-pane">
            <Preview markdown={draft.body} noteId={note.id} onOpenPath={openPath} />
          </div>
        )}
      </div>
      </div>
    </section>
  );
}
