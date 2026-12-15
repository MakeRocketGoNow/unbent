# The offline shell, the local library, and builds side by side

These sections were in `AGENTS.md` until 2026-12-15 and are unchanged but for their
place: comments across the code still cite them as "AGENTS.md" by heading or rule number,
and the headings are the same here. They left that file because it is read into every
agent session whole, and a trial (three sets of instructions, three runs each, one task
across the store, the API and a settings page) scored the same with 4 KB of it as with 91.
Read the part for the area you are changing; nothing reads it for you.

## The offline shell, and the local copy of the library

The app opens with no connection and works: a service worker (`apps/web/src/sw/sw.ts`) keeps
the built app on the device, and the account's library (notes, notebooks, tags, the rows for
its files) lives in a SQLite file in the browser's origin-private file system
(`apps/web/src/store/`), kept current by the change feed and written to first. A few rules
hold it together, and most are easy to break from code that never mentions it.

**Every read a view makes comes from the local copy.** `queries.ts` keeps its keys and
shapes; each query function derives its answer from the four collections (`store/derive.ts`,
which mirrors the server's filters and sorts, test for test), and `installLibraryQueries`
re-runs the queries when a collection changes. The instance's config and a note's history
are the reads that still go to the server, and search while
there is a connection (see the search index, below); a new read of notes, notebooks, tags or
files belongs in `derive.ts` with a case in its test, never in a request. A device whose
browser has no file system to keep the copy in (`PersistenceUnavailableError`) falls back to
the requests, which is the app as it was: nothing offline, nothing kept. So does a read made
online while the library is still opening, after two seconds (`LIBRARY_READ_WAIT_MS` in
`queries.ts`), and it is asked again once the open lands: an open can wait on another tab,
and a page must never wait with it. Offline a read waits for the open.

**Every note write goes through `store/actions.ts`,** never `api.x` from a component: the
change lands on the local copy at once and goes to the server from a durable outbox
(`@tanstack/offline-transactions`), which replays in order, one entry at a time, with a
growing wait. Two rules keep the queue from sticking, each with a test: every answer the
server would give again (a 4xx other than a lapsed session, a timeout or a rate limit, a
refused precondition) is a `NonRetriableError` that ends its entry, and a `saveNote` whose
note has a later entry in the queue does nothing, since each save carries the whole draft.
Three 402s are kept rather than ended, because the answer changes when the person acts
and ending the entry would roll back what they typed: a lapsed plan's (`plan-refused.ts`),
a store past its room's (`STORAGE_FULL` with `of: 'notes'`, `store-full.ts`), and a free
account's note past its count (`FREE_NOTES_FULL`, carried by `store-full.ts` too). While
any waits at the head of the queue the deletes go to the server round it
(`roundTheQueue`), and the one that ends a refusal (a checkout, a purge) sends the kept
entry again at once. The third holds back saves the server would take, so the actions
refuse such a note on the device before it is queued (`roomForNotes`), from the plan's
last answer, which the outbox keeps per account so a page that opens offline still
counts (`onPlanRead`); only a note the device could not count reaches the queue: one
made on another device a moment ago, or on a device that has never read the plan. A
purge of that very note cannot go round the queue, since the server has nothing to
purge, so it ends the note's queued create unsent instead (`unmake`). Any
4xx is kept too while the page is behind the deploy, until the reload; see
[Builds side by side](#builds-side-by-side).
Only the tab holding the account's leader lock replays (`store/leader.ts`); another tab
waits in the lock's queue and leads the moment the holder goes, rather than staying a
follower until it reloads, as the outbox library's own one-shot election left it. A tab that does
not hold the library sends its writes to the tab that does, by name over the account's
channel (`forwardable` in `actions.ts`, `store/library-serve.ts`), so they land in that
outbox and are as durable as the holder's own. A file added to a note goes the same way (`uploadFile`): with a connection and
nothing of the note's waiting it is the request it always was, and otherwise its bytes go to
the account's `pending` shelf, its row is made at once and marked `pending`, and its upload
is an entry in the same outbox, behind the note's own. The upload names its file's id
(`X-Attachment-Id`), so a replay finds the file rather than storing `scan-2.pdf`; a direct
upload carries the same id its queued retry will, since its answer can be lost too; a
refused session, a timeout or a rate limit keeps the entry, because the bytes exist nowhere
else; any other 4xx ends it and leaves a notice the attachments panel shows. Putting a
version back from a note's history (`restoreRevision`), and clearing that history
(`clearHistory`), are requests too, and wait for the note's own queued writes first: history
is the server's, and the server keeps what a restore replaces only if it has it. Notebook,
tag and field management stay direct calls that need a connection: they are settings-page
actions with rules the server decides, and the feed delivers what they did to every device.

**A save is the draft and the copy it came from.** Its precondition is that copy's date
(`ifUpdatedAt`, MAK-113); the refusal comes back from the outbox, through `outbox.conflicts`,
and the workspace puts it to the person as before. A draft that already holds every change
the other device made goes again against the newer copy (`holdsTheirChanges`); "Keep mine"
diffs against the copy the draft came from and preconditions on theirs (`against`). A save's
base must be the row as the server last had it, not the optimistic one (`syncedRow` in
`actions.ts`) or a pending write of our own reads as a change of theirs.

**The feed engine is pure and the cursor lives beside the rows.** `store/feed.ts` is given a
way to fetch, a cursor store and the collections' sync controls; it walks the snapshot when
there is no cursor, follows the feed page by page after, and on `reset` empties everything
and walks again. The position is a fifth, local-only collection in the same file, written
after each page's rows have committed: during the walk it is the first page's `seq` and the
page to resume from, so a copy cut short by a closed tab continues where it stopped (an
archive on a phone is minutes of pages) and a page cut short is applied again (every apply
is an upsert); once the walk is whole it is that `seq` alone, and the feed is followed from
it, so anything written during the walk is replayed. Collections are ready as soon as
persistence has restored them, not after the first pull. Pulls are event-driven (open, tab
shown, connection back, socket nudge, after a replayed write), never a timer, with one
exception: a copy that is not whole and whose pull failed is tried again on a doubling
wait (`retry` in `feed.ts`), since no event comes to a tab left open on an empty list. Each
page of the feed and the snapshot has a timeout (`fetchJson` in `library.ts`): a pull that
never settles holds every later one behind it.

**A note the copy does not hold while no snapshot has been taken is asked of the server, or
reads as not available, never as missing.** `noteQuery` asks the server while there is a
connection, since the copy can take minutes on a phone and a followed link should open, and
throws `OfflineError` without one; a 404 means the id is not a note.

**A row made here may name what the server has not.** A note filed into a notebook that
does not exist yet, or tagged with a tag nobody has used, carries `notebookName` and
`tagNames` until the feed brings the ids (`LocalNote`); the derivations read those first.

**What the worker keeps is one read: the instance's config.** `classify` in `src/sw/routes.ts`
names it, matched by the whole shape of the path, never by prefix; `/api/changes` must never
be answered from a cache, since a cached page replayed over a cursor is rows applied twice or
never. File bytes are kept only when someone looks at them: an `<img>`, or a fetch carrying
`X-Unbent-View: 1`, which the PDF viewer sends. The indexer and export read every file through
the same addresses and must not send that header; a new viewer must. That cache has a budget
(`sw/budget.ts`: 500 MB, 500 files, a month, oldest-opened first), kept by an index that is
one more entry in the cache, so emptying the cache takes it too.

**File bytes someone chose, or that exist nowhere else, live under the account, not in the
cache.** `store/files.ts` is an OPFS directory named for the account with two shelves:
`kept`, the files of the notebooks this device keeps offline (`store/keep.ts`), and
`pending`, files added here that have not uploaded. A directory per note and the file under
its own name, so the worker answers a file's address from the shelf with no index, and it
does, before the cache or the network, for every read but a page load (`shelved` in
`sw/routes.ts`): the worker cannot know the stored type the server picks a safe one from,
so a navigation is never answered from a shelf. What the `kept` shelf should hold is a pure
function of the library and the kept list (`plan`); the keeper stands down while the library
is not whole (a walk has not finished, which is not the same as the last pull failing),
since a pass during the first copy would drop what it would fetch again, and
runs only in the tab that holds the outbox. It fetches through `request()` and unmarked, so
a kept notebook never fills the cache of opened files. A list of kept notebooks that cannot
be read is unknown, never empty: a pass over an empty list removes the whole shelf. The list
is read from the device at the start of every pass, because the tab that fetches is rarely
the one Keep offline was pressed in; a `BroadcastChannel` only makes that prompt. A file that is on neither shelf nor
in the cache says "Not available offline" where its preview would be (`offline-file.ts`):
one phrase, in the note's body, never a spinner and never in the head.

**Evidence decides whether the app is offline, never a hint** (`connectivity.ts`). The app
is offline while the server is out of reach: a check of `/api/health` with a timeout got no
answer, or the browser fired `offline` and nothing has answered since. It is online the
moment the server answers anything: a check, or any answer to a request the API client
made that the worker did not serve from a cache or a shelf (`confirmReachable`, called by
`request()`; the worker marks what it served, `X-Unbent-Served`). `navigator.onLine` only
starts a check, and is never allowed to veto one: while it was a veto, a laptop whose
browser was wrong about its network sat on the banner for a day with every request
succeeding, refusing saves (2026-10-13). A failed request, a socket that dropped and a save
that timed out still only ask for a check (`recheck`): letting failures flip the state was
tried first, and every new kind of failure became a new way to flicker. Settings → Offline
says what decided the current answer and when. Nothing else decides, not the outbox,
whose online detector is backed by the same store.

**API calls from the page go through `request()` in `notes-api.ts`,** which is where those
checks are asked for: a fetch with no answer becomes an `OfflineError`, which the outbox
treats as retriable. Code that retries on a network error must recognise `OfflineError` as
one (`transient` in `export-archive.ts`): it is an `ApiError` with status 0, not the
`TypeError` fetch throws. Two deliberate exceptions, and nothing else should join them:

- `apiFetch` in `attachment-text.ts`: the indexer. It runs inside the import Web Worker,
  where the page's connectivity store does not exist, and it reports its own failures to
  the page. (It must also never send `X-Unbent-View`; neither must export.)
- `device-api.ts`: Better Auth's device and one-time-token endpoints under `/api/auth/`,
  which the service worker never touches and whose screens report their own failures.

**What this device keeps of an account goes when the account changes hands, and the
outbox goes only then.** `clearOfflineCaches()` runs on sign-out, on a refused session, on
account deletion and when a different person signs in. The worker's caches go every time;
they are keyed by address and cheap to refill. The local store, its search index, the outbox and the
account's files directory (`store/wipe.ts`) are keyed by account, and the outbox holds
writes the server has not heard of (the files directory holds the bytes of its uploads) so they go only when the account has changed hands for good: sign-out and account
deletion remove every account's, a different person signing in removes every account's
but their own, and a refused session (someone who edited offline for longer than their
sign-in lasted) closes them and keeps them, so their sign-in reopens the store and replays
what waited. Sign-out first waits a few seconds for the outbox to drain. The names are in
`store/names.ts` and nowhere else. A new way for the account on a device to change hands
has to call it too, and say which of the three it is.

**One tab holds an account's library on a device; the others are its clients.** A Web
Lock named for the account (`store/library-lock.ts`, `libraryLockName`) says whose. A tab
that finds it held opens nothing of its own: it joins the account's `BroadcastChannel`
(`store/library-channel.ts`), is sent the holder's four collections as rows and every
change to them after, and derives what it draws from those rows itself, as the holder
does from its collections (`store/client-library.ts`); the feed's state, the outbox's
status and the keeper's are mirrored the same way, so every hook and query reads a client
as it reads the holder and nothing in the chrome tells the tabs apart. What crosses as a
call is what only the holder can do (a write, a search of its index, keeping a notebook,
a conflict resolved) and a call's failure comes back as the class it was (`carry`,
`revive`). Settings → Offline still says which tab holds the file, with Open here beside
it: that takes the lock with `steal`, the tab that held it closes its library and attaches
as a client. A client waits in the lock's queue and opens the library on its own the
moment the holder's page goes or closes its library, keeping its rows and holding its
calls meanwhile, so closing the holding tab needs no press; a call in hand when the
library moves to this tab is made again here (`LibraryMovedError`). A new thing a client
needs of the holder is a message in the channel's one list, or a name the holder's
dispatcher runs. There are two channels, and no third: the account's, which every tab
of the account hears, and one per client for what is that client's alone: the rows
above all, since a browser decodes a message in every listening tab before any can drop
it, and the library is tens of megabytes. A browser without `BroadcastChannel` reads the
server as every second tab did before 2026-10-13, under `LibraryElsewhereError`.

This replaced every tab holding the library at once: each its own connection to the
store's file, taking turns on its one access handle; each a connection to the outbox's
database; one the leader of each collection, with the others' writes going through it by
message; one the outbox's leader. Four coordinators that knew nothing of each other made
states nobody designed (a follower left behind by a closed leader, an open waiting for
good on a handle a frozen tab held, a wipe blocked on a connection in a tab on the
sign-in screen), and forty commits in four days bounded and queued around them
(2026-10-07 to 10-10). The libraries' cross-tab paths are still underneath, and untested,
since nothing exercises them now; do not build on them. The owner could be a
SharedWorker on the desktop later; the protocol does not care which tab or worker
answers, and Android Chrome has no SharedWorker, so the holding tab is the owner for now.

Three things keep a wipe from wedging the next sign-in, and a new way to hold or wipe the
library has to keep them. The wipe tells the other tabs, over the channel in
`store/wipe.ts` (`installLibraryCloser`), all but a tab holding the account a sign-in's
wipe keeps (which keeps its library), and `recordSession` closes the library in any tab
whose session the server has refused, so a tab left on the sign-in screen holds nothing;
a tab told to close then asks the server who is signed in, so it does not open the old
account again from the session it remembers. The outbox closes its connection on
`versionchange`, which is how IndexedDB asks, and the library closes with it. And
`acquireLibrary` answers its caller within `LIBRARY_OPEN_TIMEOUT_MS` whatever the open is
doing (a refusal past the bound, reported, and the page reads the server) so a wedge is
a page with no local copy rather than a dead app. A tab that holds the library and is
wedged on something it waits for, or a window someone forgot, is what Open here in another
tab is for: the lock is taken from it and its library closes. A tab the browser has frozen
is not: its worker cannot hand the store's file over, so the taking tab's open waits out
`LIBRARY_OPEN_TIMEOUT_MS` and reads the server until the frozen tab is closed or resumed,
when the open finishes on its own. A client that was served once and whose holder then
froze is in the same place: its hello goes unanswered until the holder resumes or goes,
and meanwhile it reads the rows it has and holds its writes. A tab that has never been
served does not wait: three hellos in six seconds with nothing heard from any holder
(no `serving`, no rows, no `opening`) is a tab that holds the lock and runs nothing for
this account, frozen or on a build from before the channel, and the client takes the
library over (`UNANSWERED_HELLOS` in `client-library.ts`), under the deadline its attach
was given, so beside a frozen tab whose worker still holds the file it is refused at the
same twenty seconds as before and no later; a takeover by a tab that was served once is
a new ask and gets a bound of its own. A tab granted the lock says `opening` on the
channel before its open and in answer to every hello until it serves, for exactly this
reason: a hand-off on a phone takes seconds, and a client waiting on one must not read
that as silence. Before this, every reload with an older tab left open after a deploy
was twenty seconds of nothing and then the server (2026-10-14).

Every open and close of the library is a step on one queue in `library.ts` (`enqueue`),
run only after every step before it has settled and never abandoned. A new way to open or
close the library is a new step there, never a call beside the queue, and what is bounded
is what a caller waits, never the step (a wipe's wait is `CLOSE_WAIT_MS` in
`store/wipe.ts`). A close that takes a stuck open's entry halts its engine, socket and
listeners at once (`halt` in `open`), so an open a sign-out moved on past pulls nothing
into a file the account no longer owns; the store and the outbox stay the step's.

**Offline is not `readOnly`, and it no longer locks.** The trash's `readOnly` turns the
autosave off and drops the draft. Offline, the note is as editable as ever and the head
still says "Saved": one word, because beside a title on a phone the head has room for
about that, and a sentence there shrank the title twice. What the server has not heard of
is said elsewhere: a cloud glyph beside the word while *this* note has an entry waiting in
the outbox (`NotSyncedMark`, "Not synced yet" on hover or tap), the banner for the device
being offline, and a line in the strip when writes have waited online for a few seconds
(`SyncingLine`). What fades is what needs the server now (Auto-fill, the ⋯ menu,
and copying, moving or deleting a file) and a new control that needs the server should
follow `offline`, not lock the note. Adding a file does not fade: it is queued, and its row
in the attachments panel says "Waiting to upload" until it has gone, and Delete on that row
takes the file back without the server ever hearing of it (`cancelUpload`).

**Search has two engines and one key.** With a connection the server answers, because it
holds every file's text. Without one, `searchQuery` asks the device's index
(`store/search-index.ts`): four FTS5 tables in a SQLite file of its own beside the
library's (`unbent-<account>.search.sqlite`), declared as the server declares its own, with
`toFtsQuery`, the tokenizer and the title weighting shared from `@unbent/shared` so the two
cannot drift. The index holds ids and text; `store/search-local.ts` answers the joins and
the filters from the library's rows with `derive.ts`'s own predicate, so nothing about a
note's notebook or tags is copied into the index to go stale. It is a file of its own
because the library's connection belongs to the persistence layer's transaction queue, and
a search on it would sit in front of every save. Everything in it is derived, so there are
no migrations: bump `SEARCH_INDEX_VERSION` and it is built again.

`SearchSync` keeps it in step, in passes, in the tab that holds the outbox and only once
the library is whole: the keeper's rules, for the keeper's reasons. The first pass
compares every note by stamp; after that the library names the notes that changed, and a
new way for a note to change that does not go through the collections will not be indexed.
Files' text is never synced wholesale: `textPlan` wants it for notebooks kept offline and
the last `RECENT_NOTES` notes opened here (newest first, up to `RECENT_TEXT_LIMIT`
characters between them, a file let go for room keeping an entry that remembers its length
so the plan does not fetch it again) and fetches it by file id from
`POST /api/attachments/texts`, which cuts its answer on bytes. An answer from the device
carries what it covered (`LocalCoverage`), and the line under the results
(`SearchCoverage`) says so; a new place that shows search results offline must show it
too. The index tests run on the same `wa-sqlite.wasm` the browser loads
(`store/test-search-db.ts`), and `pnpm gate:offline` checks the whole path with the
network cut.

**A deploy's worker takes charge at once, and no page is ever moved onto it.** A page load
is answered from the network first and from the cached shell only when the network does
not answer (`sw.ts`), so a reload is always the newest build. Each build's shell is in a
cache named for the build (`shellCacheName`), kept while a page says it is running that
build (`RUNNING`) and for the previous build regardless, so a tab left open across any
number of deploys keeps finding its chunks after the new worker has taken charge;
`recoverFromMissingChunks` reloads a page once when a chunk is gone all the same, for
the pages the worker never heard from. The one thing the
page says is that a reload is needed (`UpdateSnackbar`), and only when the worker's
compatibility level is not the page's own (`COMPAT_LEVEL` in
`@unbent/shared/compat`, stated by the worker and on every API answer): an ordinary
deploy says nothing. The rules this replaced (a
change of section, five minutes away, nothing touched since the load, at once on dev and
previews) each answered a reload that drew the old build or lost someone's place, and
between them still moved every other tab onto a worker that had deleted their chunks.
`pnpm gate:offline` checks that a removed chunk is a 404 and that the shell is kept under
the build's name; a deploy while a tab is open is checked by hand (a second build, then
`update()` from the page).

**Never delete `sw.js`.** The Worker answers an unknown path with `index.html`, so a deleted
worker script is a 200 the browser cannot install, and the old worker stays in charge on
every device indefinitely. To retire the worker, ship one that unregisters itself and
empties its caches.

**Testing it.** Component tests feed an in-memory library (`store/test-library.ts`), under
which the actions fall back to the mocked API; the outbox and the file system are checked in
a real browser. Vite's dev server does not run the worker: build the web app and load the
Worker's own port, which serves `apps/web/dist` beside the API: this checkout's `API_PORT`,
not Vite's. The Browser pane cannot register a service worker at all, so drive a headless
Chrome over the DevTools protocol instead (the gate scripts from MAK-140's spike are the
shape). Take a connection away with `Network.emulateNetworkConditions` on the page *and* on
every service-worker target, attaching one session per target and reusing it: emulation is
per session, and a second attach leaves the first one's conditions in force. `pnpm gate:offline`
(`scripts/offline-gate.mjs`) is that, kept: with `pnpm dev` up, the demo account seeded and
the web app built, it installs the worker, cuts the network on the page and the worker, and
checks that a page load with the worker's caches emptied still loads and fills them
again, that a file not on the device says so, that the worker, its caches and the library
survive, that an opened file draws again, that a file added offline uploads on
reconnect, and that search answers from the device: a note by its body, a PDF's text only
once its notebook is kept, and the server's answer in place on reconnect. Run it before asking anyone to test offline behaviour by hand. On a phone,
**never clear site data between attempts**: that removes the worker, and the app cannot
open offline again until Settings → Offline says it is on the device. The real check
is still airplane mode on the phone, with `adb reverse --remove-all` as well when the app
points at a local instance: airplane mode alone does not cut the adb tunnel. The persistence
worker applied rows at about 25 a second on the emulator (1,500 notes in 70 s) against well
under a second on a desktop, so an archive takes minutes to settle on a phone; measure on a
real device before tuning it.

## Builds side by side

**A page stays on the build it loaded, and is asked to reload only when it cannot keep
up.** Every merge deploys, and a page left open (an installed app on a phone is resumed
for weeks) keeps running its own build against the newest server, the newest worker and
tabs on newer builds. Most deploys change nothing it relies on, and say nothing. One
that does raises `COMPAT_LEVEL` (`packages/shared/src/compat.ts`), and every page on a
lower level is asked to reload once it deploys: from its next API answer, which states
the level (`X-Unbent-Compat`), or from the new worker taking charge, whichever comes
first. Asked, not made, and what the page sends meanwhile is not lost for it: a write
the server refuses while the page is behind the deploy is kept, not ended, and waits
for the reload (`refusal` in `store/actions.ts`). The build that replays a queued write
rebuilds its request, so after the reload a kept save goes out in the new shape. A
queued `createNote` is the exception, since it stores its body as sent. The outbox is
the holding tab's, which may not be the tab that reloads: a client on a higher level
than its holder takes the library over (`onOtherLevel` in `client-library.ts`), so the
reload in front of the person is the one that sends the queue. The queue is not
paused on a raised level: most bumps are not about what the server takes, and saves
held for no visible reason are worse than the rare one this keeps. Keeping the old shape
working is still the first protection; this is the second. The notice used to show for
every deploy, and the people trying the app were asked to reload after every merge for
nothing.

The decision is made in the commit that changes the contract, and the contract test
(`apps/web/src/compat/contract.test.ts`) is what asks for it. It compares the code with
`contract.json`, the record of what the level was last decided for:

- **Request schemas** (every zod schema `@unbent/shared` exports) are compared as JSON
  Schema. One that accepts at least what it did, and gained no value or type, fits, and
  a local run of the test records it on its own; commit `contract.json` with the change.
  A value or a type it gained (a new field type, an option, a value that can be null now)
  asks, because the server stores what it accepts and answers it to old pages too. One
  that accepts less
  (a field required now, a lower limit, a value or a type no longer accepted) refuses
  an old page's request, and an old outbox's replay, with a 400 that loses the write;
  it cannot be recorded without raising the level. Prefer making it fit: keep accepting
  the old shape beside the new one.
- **What the builds share with no schema** is fingerprinted by area, with comments and
  spacing taken out, and a change asks that area's question: the worker and every module
  it imports (found by following its imports, so a new one joins on its own); the tabs'
  channels and locks, and the actions a client forwards to the holder (`forwardable`, and
  each one's signature); what is kept on the device (the collections, the feed's
  position, the outbox's metadata, the search index); and the types the API answers with,
  in `@unbent/shared` and the page's own in `notes-api.ts` (an interface that only gained
  fields fits). Busy files are read for their declarations only, so a change to a body
  does not ask.

When it asks, answer it: `pnpm compat:update` when a page from the previous build still
works with the change, `pnpm compat:bump` when it does not. Never record a change you
have not judged, and say which it was, and why, in the commit. A bump costs everyone one
reload; a wrong "fits" costs the person on the old page a write or a broken screen.

What the test cannot see is yours to catch, and `pnpm compat:bump` is for it too:

- **A refinement** (`refine`, `superRefine`) on a request schema: zod writes none of them
  into JSON Schema, so a tightened one passes.
- **A body a route defines for itself** in `apps/api/src/routes/` rather than in
  `@unbent/shared`: notebook rename and edit, tag edit, the storage add-on, client error
  reports, and two queries. A new body a page sends goes in `@unbent/shared`, where it is
  checked.
- **An answer changed on the server alone**: a route's response that no type in the
  answers area mirrors, or one whose mirror in `notes-api.ts` was not changed with it.
- **What a page reads that is not a type**: a header, an error `code` the page switches
  on, an address the page builds. And a meaning that changed under the same shape.
- **What the device keeps that no listed declaration names**: an outbox entry's
  `mutationFnName` (a renamed one is never replayed), the list of notebooks kept
  offline, a `localStorage` key.
