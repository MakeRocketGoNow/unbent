# The per-account store, the plan, and rows read

These sections were in `AGENTS.md` until 2026-12-15 and are unchanged but for their
place: comments across the code still cite them as "AGENTS.md" by heading or rule number,
and the headings are the same here. They left that file because it is read into every
agent session whole, and a trial (three sets of instructions, three runs each, one task
across the store, the API and a settings page) scored the same with 4 KB of it as with 91.
Read the part for the area you are changing; nothing reads it for you.

## The per-account note store

Every account's notes live in one SQLite-backed Durable Object per user: `UserStore` in
`apps/api/src/store/`, reached through `reposFor` in `lib/repos.ts`. D1 keeps the control
plane: Better Auth's tables, OAuth and MCP clients, upload grants, and the account
directory. The object is the repository: `NotesStore` and `AttachmentsStore` hold the SQL,
with no `user_id` anywhere, because the database is the user; `lib/notes-repo.ts` and
`lib/attachments-repo.ts` are facades over the stub, one RPC call per method, keeping the
signatures every route and tool was written against. The decision and its reasons are in
MAK-128; the short version is that the sync change feed and note history are storage
features, and building them on D1 and then porting would be paying twice. "Where your notes
live" in `docs/architecture.md` is the user-facing account of the same thing.

A change to the notes data plane is a change in `store/`, and usually nothing else: the
facade is one line per method. A new query goes into the store with a rows-read bound in
`apps/store-tests`; a new thing a route needs in one request goes on `UserStore` as a
composite and on the facade as a passthrough.

Five rules, held by tests where a test can hold them:

1. **The object touches its SQLite and nothing else.** No `fetch`, no R2 bytes, no
   AI/Anthropic/Typesafe calls in `src/store/`. Those happen in the Worker before or after
   the object call. Blob *keys* go through the object (it owns `attachments`); bytes never
   do. `StoreEnv` names nothing, so the compiler refuses a binding, and `guards.test.ts`
   reads the source for the rest.
2. **Ids stay globally unique UUIDs** even inside a per-user database. `(owner, id)` is the
   key any future sharing would use, and export/import keeps working across accounts.
3. **The owner's object is the source of truth.** If sharing ever comes, a grantee reads
   and writes through the owner's object; the grantee's holds a shortcut. Nothing to build
   now.
4. **The change feed is per user with a sequence cursor**, never global. Built: see
   [The change feed](#the-change-feed) below.
5. **Each RPC call is a billable object request.** Prefer a composite method on `UserStore`
   (`listPage`, `exportPage`, `getWithFiles`, `notebooksOverview`, …) to a second call in
   the same request, and check calls per page load when adding a route.

Things about working on the store that are easy to get wrong:

- **Schema files are append-only.** `store/schema/0001-init.ts` is applied once per object
  and never edited again; a change is a new `0002-<name>.ts` appended to `SCHEMA`, additive,
  applied on each object's next wake. There is no down migration. After a deploy that
  carries one, run the sweep (`POST /api/admin/store/sweep`, operator only, one batch per
  call until `done`) so every object migrates now and a failure is in the log today.
- **Object tests need a fresh object each.** The vitest plugin's storage isolation does not
  reach SQLite-backed objects, so `freshStore()` in `apps/store-tests/test/helpers.ts` mints
  a random name per test. Never name an object in a test.
- **The directory is the only thing that can turn a wipe on.** The sweep wipes an object
  only for a tombstoned directory row or one whose `user` row is gone; a missing row never
  wipes anything, and a row is dropped only once the user row is gone too, its late writes
  are over (`LATE_WRITES_MS`: a session open at the deletion writes on its cached cookie
  for a while after it) and nothing is left under its prefix in R2. Keep it that way: the
  row is the only thing that names a deleted account's prefix. The local test purge
  (`purge-fixtures`) drops its actors' rows at once, since nothing writes as them once
  the suites are over, but clears their files first all the same.
- **Subrequests are the budget inside one invocation.** Fifty on Free, and every D1 query
  and every store call counts. The sweep walks twenty accounts a run at two store calls
  each; a dump is one store call per eight-megabyte slice (`dumpSlice`), so one for a
  small account and about five for an archive; the daily dumps at :47 count every call
  and stop an account's dump rather than pass fifty (`lib/backups.ts`); anything new that
  loops over accounts or pages D1 needs the same shape. CPU is a budget too (ten
  milliseconds an invocation on Free, thirty seconds inside an object) so work over a big
  result, like turning a dump page into SQL text, is done in the object and forwarded.
  unbent.app itself is on Workers Paid (ten thousand subrequests, thirty seconds of CPU a
  cron run), but a fork deploys this same Worker on Free, so anything every instance runs
  keeps to Free's numbers. Only a feature an operator has to switch on may be sized for
  Paid, and it says so where it is switched on.
- **Nothing periodic may scan a table.** The sweep reads `usage()` (the one `note_counts`
  row and the database size), never `stats()`, which counts every table and is the
  operator's. An hourly `stats()` on an archive-sized account would read every row of it
  twenty-four times a day. The rows-read test bounds `usage` at a handful. The daily
  dumps are the one periodic read of whole stores, by design, and only of accounts whose
  feed moved since their last dump or whose dump is a week old: an unchanged account costs
  `dumpBegin` two `_meta` rows, and a dump reads each row once, which the rows-read test
  pins.
- **A new D1 index changes other statements' plans, not only the one it was added for.**
  The planner has no statistics, so an index is taken by every statement on its table
  that can use its first column: at the cutover, a plain `user_id` index added for the
  copy turned a file lookup by note into a read of every file of the account. Before
  adding one, `EXPLAIN QUERY PLAN` the table's other statements on a SQLite built from
  `apps/api/migrations/` (`migrations.test.ts` shows how), and prefer an expression
  index, which only its own spelling can use.
- **Local state is D1 *and* `do/`.** The reset scripts clear both; clearing one by hand
  leaves ghost objects. `worktree:setup` copies both.
- **Nothing but the sweep deletes a file's object, and nothing deletes one the store has
  not tombstoned.** Every store method that deletes an attachment row writes the file's
  key to `deleted_blobs` (0005, `store/deleted-blobs.ts`) in the same transaction, and
  the hourly sweep (`lib/sweep.ts`) deletes from R2 what has sat there thirty-five days,
  five more than a restore can reach, so a store wound back finds its files. The keys
  the purge methods return are for the count, not for the caller to delete; a route that
  called `BLOBS.delete` on them would take the thirty-five days back. Account deletion
  is the one path that deletes objects by prefix: at once, and again from the sweep
  before the account's row is dropped, for files a still-open session uploaded after the
  deletion. A new way to delete a row has to tombstone; a new way to record one has to
  `revive` its key, as `record` does, since a replayed upload can bring a tombstoned key
  back as a live file.

- **A store is whole, wiped or loading, and answers only when whole.** `POST
  /api/admin/store/load` empties an object and fills it from a dump in pages, with a
  marker in the object's key-value storage (`LOADING_KEY`) from the `deleteAll` to the
  last check; while it is there `ready()` throws `StoreLoading`, which is `retryable`, so
  a request gets the 503 the Worker already answers for a passing unavailability and the
  sweep and the daily dumps defer. Only `loadFinish` clears it, after the owner and
  schema checks and the migration, and only `wipe` and a point-in-time restore take it
  otherwise. A new data method must go through `ready()`, or it answers from a
  half-loaded store. The statement scanner and the rules for which statements run are
  in `store/load.ts`, pure and unit-tested; a dump holds `CREATE` and `INSERT` and
  nothing else runs.

### Note history

`note_revisions` (`0003-revisions`, `0004-revision-props`, `store/revisions.ts`) holds the
note as it stood before a write changed it: its title and body, and since MAK-170 its
notebook, tags and field values (`props`, one JSON column); "Undoing an edit" in
`docs/history-and-trash.md` is the user-facing account. What to know before changing it:

- **`NotesStore.update`, `updateMany` and `restoreRevision` are the only writes that keep
  a copy**, in the transaction that makes the change. A new method that changes a note's
  text, fields, tags or notebook has to decide, and say in its comment, why it does or
  does not. `appendToBody` and import do not, and neither does what a notebook's or a
  tag's own management does to the notes under it, each for a reason given on `update`.
- **Who is writing decides how often.** A person's edits keep one copy per
  `REVISION_WINDOW_MS`, whatever part of the note they change. The MCP tools pass
  `by: 'assistant'`, which keeps a copy even inside the window unless what is being
  replaced is the output of an assistant's write that already left one (`through` on the
  row is how that is told). `by` is not in the HTTP schema, so a browser cannot claim it
  and a new MCP tool that writes a note must pass it.
- **A copy with no `props` is "not recorded", never "had none".** Every copy kept before
  0004 is one. It shows no fields and a restore leaves the note's own alone; code that
  reads `props` must keep that difference.
- **Restore goes by id and never fails over what no longer fits.** `planRestore` is the
  one place that decides what a restore writes and what it skips (a deleted notebook, tag
  or field; a value its field can no longer hold), and `getRevision` answers the same plan
  as `unfit` so the sheet says it before the press. `diffProps` in the web app mirrors its
  rules to draw Changes; change one and change the other.
- **Not in the feed, the export or the local library.** Fifty bodies per note on every
  device is what that would cost. The History sheet reads the server each time it opens.
- **Pruned on the write that adds a copy, for that note only**, no cron. Bounded in the
  rows-read test with the other hot queries. The three numbers (`REVISION_WINDOW_MS`,
  `REVISIONS_KEPT`, `REVISION_MAX_AGE_MS`) live in `@unbent/shared`, because the History
  sheet states them to the person; change them there and nowhere else.
- **Clear history waits for the note's queued writes** (`clearHistory` in
  `store/actions.ts`), like a restore. A save still in the outbox would land after the
  clear and keep a copy of the very text the person was clearing.
- **Revision ids are integers**, the one exception to rule 2. A revision is never exported,
  shared or in the feed, and is only addressed under its note, so a UUID would buy nothing
  and cost one more index row per copy. A new table whose rows can be exported or named
  across accounts does not get the same exception.

### The change feed

Every write to a store records what it touched in the `changes` table (`0002-changes`),
and `GET /api/changes?since=` answers "what changed since N?" from it; the contract is in
`packages/shared/src/feed.ts`, the writer in `store/feed.ts`, the reader on `UserStore`
(`changesSince`, `snapshotPage`). MAK-139 built it; MAK-140's local store is its reader.
Rules that hold it together, each with a test:

- **Record inside the transaction that made the change, after the change.** `Feed.record`
  opens no transaction of its own, so every write method calls it from its `tx()`: the
  single-statement methods gained one for this. The rows are held until the outermost
  `tx()` is about to commit (`Sql.onCommit`) and written then, with the counter once, so
  a write that records from several helpers still costs one counter write, and a write
  that rolls back wrote nothing. `feed-coverage.test.ts` greps the object's methods and calls every write
  once: a method that writes a data row without advancing the counter fails by name, and
  a new method lands in one of its three lists or fails there too.
- **A row for every entity whose rendered shape changed, from the method that knows.**
  A feed note carries its tags and notebook by id only (`tagIds`, `notebookId`), never by
  name, so a tag or notebook rename is one row and a delete one tombstone, and a client
  renders the names from the tags and notebooks it holds; a merge names the notes whose
  ids moved. Field values keep their carried names for the one definition a client
  cannot hold, a deleted notebook's tombstone; see `FeedNote`. A field conversion, deletion or
  cleared option records the notes whose values it rewrote. A notebook is one row except
  a delete, which names the notes it unfiled. A file added or removed records the file
  and its note; text arriving records the file alone. `feed-writes.test.ts` pins each
  method. A tag on an imported archive renamed must never be the archive sent again.
- **The trash is an update; only a purge is a tombstone.** A client keeps its trash.
- **No counts in the feed.** Tagging, filing and trashing a note move a notebook's and a
  tag's counts without recording either, so a count carried on a tag or notebook row
  would be wrong by the next write. A client derives counts from the notes it holds.
- **One row written per change and one per transaction**, by construction (the flush at
  commit), measured and bounded in `feed.test.ts`. No other index on `changes`: each would be a row written per change.
  Pruning (50,000 rows, 90 days) reads nothing until it has something to delete, and
  deletes old rows 500 a write by key range, never by a subquery that scans.
- **A cursor the feed cannot serve gets `reset`, never a partial page.** From another
  epoch than the one the client sends with its cursor (`?epoch=`; a client that follows
  the feed always sends it), past the counter, or before the oldest row kept. The restore
  route changes the epoch (`feedRestored`) once a restore is applied and tells the sockets;
  `POST /api/admin/store/feed-epoch` does it by hand.
- **The push is an optimisation and carries only a number.** `GET /api/changes/socket` is
  forwarded to the object's `fetch`, the one `fetch(` the guard test allows in `store/`
  and the only way a socket reaches an object (it cannot cross RPC). Accepted through the
  hibernation API, so an idle device costs no duration; keep timers and alarms out of the
  object, or it never hibernates. After a write that recorded, `{"seq": N}` goes to every
  socket and nothing else; incoming messages are ignored and pings are answered at the
  edge. A client that never connects a socket is still complete: pull on open, on focus,
  after a write.
- **A page is cut on bytes** (`FEED_PAGE_BYTES`, 4 MB of bodies) and always carries at
  least one note, so it never nears the 32 MiB RPC ceiling; `more` says to call again.
  `changesSince` and `snapshotPage` are bounded in the rows-read test at about nine rows
  per note.
- **Ids may come from the client.** `POST /notes` and a duplicate take an optional UUID
  and answer 200 with the holder of a taken id, so a replayed request makes no second
  note (`createOrFind` / `duplicateOrFind`, which say `existing` beside a plain `Note`;
  `create` itself still refuses a taken id). Nothing else needs a client id yet.

## The plan, and what a lapsed account may do

An instance with the four `STRIPE_*` settings sells a plan (MAK-108; "Selling the plan" in
`docs/billing.md`; Stripe Managed Payments is the merchant of record, Paddle was until
2026-10-22), and every account on it is on its trial, paid for, comped, or lapsed. A
lapsed account is on the **free plan** (2026-10-24, "The free plan" in the same doc):
`free` while it holds at most `FREE_NOTES` notes, live and trashed together, and
`FREE_STORAGE_GB` of files, and writing as before except a note past the count; past
either it is `inactive`, **read-only**: every write is refused with a 402 except a
delete, and reads, search, export and an assistant's reads keep working. Which of the two
is what it holds, so nothing switches it: deleting for good under the limits is a way
back as well as subscribing. These hold that:

- **The rule is global and deny by default.** `requireActivePlan` in
  `lib/plan-middleware.ts` runs in front of every `/api` route, and a write from a lapsed
  account is refused unless `EXEMPT` there lets any account make it, with its reason, or
  `HELD_IN_STORE` lists it as a route whose every write goes to the store with the free
  plan's limits, where the store decides. A new mutating route is read-only for a lapsed
  account until someone adds it to one of those lists, and `plan-middleware.test.ts`
  reads the app's route table and fails by name on any mutating route that is on
  neither, so a new route has to be classified, out loud, in the commit that adds it.
  The MCP endpoint is one POST for every tool, so its write tools are classified the same
  way (`HELD_IN_STORE_TOOLS` and `ALLOWED_INACTIVE` in `mcp/plan-gate.ts`), and a test
  reads every write tool off the modules.
- **The store decides free from read-only, in the call that would write.** What an
  account holds is its store's (`note_counts`), so the Worker carries the free plan's
  limits with each write the way it carries the store's room (`writeLimitsOf`, through
  `reposFor`) and `UserStore.assertFree` refuses there: `PLAN_INACTIVE` past the limits,
  `FREE_NOTES_FULL` for a write that makes notes at the count. No request pays a second
  call to ask first; the rows-read test bounds the check at the counts row. A new store
  write takes the limits (whole, `freeOnly`, or `roomOnly` for a file's text) and says
  which in the comment over the method list, and a new write that makes notes passes how
  many (`adding`). The plan read (`GET /api/me/plan`, `accountPlanFor`) is the one read
  that asks the store what a lapsed account holds, to answer `free` or `inactive`.
- **What the account is, is derived.** `planStateOf` works the row out against the
  clock, and `accountStateOf` reads a lapsed row against what the account holds; nothing
  flips rows on a timer, and the page re-reads the plan at the row's instants rather than
  locking itself by the clock. A comp is set from the operator's page, never
  with a Stripe coupon (a 100% coupon there still asks for a card) and while it
  runs the webhook changes nothing on its row (`planPatchFor`), since a former
  subscriber who is comped still has the customer id the webhook finds rows by.
- **Bytes are checked where they come in.** Every path that stores or copies a file
  passes a `quota` to `storeAttachment` or `copyAttachments` (lib/quota.ts); the sum it
  is checked against is the store's own (schema 0008), never a read of the files table.
  A lapsed account's quota is the free plan's gigabyte (`storageGbOf`).
- **The store itself is bounded too** (MAK-234): half a gigabyte plus a tenth of the
  quota, since note bodies, their history and files' text live in the object's SQLite
  and nothing in the quota counts them. The limit travels with the repos (`reposFor`
  requires a source for it), and `UserStore` checks it against `databaseSize`, which
  reads no row, on every write that adds the person's or an assistant's text; deletes
  and purges take none. A new write of outside text takes the limit, and a new
  `reposFor` caller that writes must not pass `noWriteLimits`.

Where billing is off (every fresh checkout, every fork) none of this exists: every
account is active for good, the Plan tab is not drawn, nothing reads a plan row, and no
write carries the free plan's limits.

## Rows read are still the budget

The rows a Durable Object's SQLite reads and writes are metered as D1's were. Production
ran on Workers Free until October 2026, and the shared database ran out of its daily reads
twice in one week before the query plans were fixed. It is on Workers Paid now, where the
same rows are a bill rather than a wall, and a fork is on Free until its operator decides
otherwise, so the rule did not move with the plan. A change to a query is judged by the rows it
reads on an archive-sized store, not by whether it returns the right rows. The accounting
is the `[store]` log line the `Sql` seam writes for any statement over two thousand rows,
with the user id and the statement; `POST /api/admin/store/sql` runs `EXPLAIN QUERY PLAN`
against a real account; and the rows-read test at the end of
`apps/store-tests/test/notes-store.test.ts` bounds every hot query on a three-thousand-note
store. A new query belongs in that test.

The planner has no statistics (there is no `sqlite_stat1`) and takes the first column of an
index to be selective. Every notes index leads with `deleted_at`, which matches every live
note, so `+deleted_at` (the unary plus keeps that column's index out of the plan while the
condition still applies) is written wherever an `id IN (…)` run or a tag filter is the
way in, and `+n.notebook_id` beside a tag filter for the same reason. `liveCondition` in
`store/notes-shared.ts` is where it is applied. Measure a new index or a `+` against a tiny
notebook as well as the big case; on the shared database a global index once made a
30-note notebook read 13k rows.

D1 serves the control plane only (the note tables were dropped by migration 0036 after
the cutover) and its reads still count against the same daily total.

Do not run `PRAGMA optimize` or `ANALYZE` on production, whatever the documentation
suggests: not on D1, and not inside an object. Measured on a copy of the archive, the
statistics they write made the image-queue queries two to three times worse, and a full
`ANALYZE` reads about 572k rows on its own. The plans this codebase depends on are pinned
in SQL instead; the read-only SQL route refuses a `PRAGMA` for this reason among others.
