# Working on Unbent

This file holds only what no type, test or script will tell you, because it is read
into every session whole. The reasons for how a part is built are in the comments beside
it, which are thorough here: read them before changing the code they sit on.

The longer record is in `docs/contributing/`, to open when you work in its area. Comments
in the code cite its sections as "AGENTS.md" by heading or rule number, from when they
were here; the headings are unchanged.

- [conventions.md](docs/contributing/conventions.md): the UI bar, `Button`, icons,
  tooltips, `Confirm`, comments, commits, real notes.
- [running.md](docs/contributing/running.md): dev servers and ports, worktrees, the
  Android emulator and iOS simulator, sample notes, signing keys, shipping to Play.
- [offline.md](docs/contributing/offline.md): the service worker, the local library and
  its outbox, tabs, connectivity, search on the device, builds side by side.
- [store.md](docs/contributing/store.md): the per-account store and its five rules, note
  history, the change feed, the plan and lapsed accounts, rows read.

**A new rule does not start here.** If a machine can hold it, it is a rule in
`scripts/check-conventions.mjs` or a test, with the reason in the failure message. If it
explains why something is built as it is, it is a comment beside the code or a section in
`docs/contributing/`. It is a line in this file only when it is a judgment call or names
something that is the user's, and the check caps this file at 8 KB so that it displaces
something when it is.

## What the checks hold

`pnpm typecheck`, `pnpm test` and `pnpm check:conventions` must pass. `apps/android`
(`cd apps/android && ./gradlew test`) and `apps/ios`
(`swift test --package-path apps/ios/Packages/UnbentCore`) are outside the workspace and
`pnpm -r` skips them.

Several tests read the source and fail by name when a rule is crossed: a store write
that records nothing in the change feed, a mutating route no plan list classifies, a
request schema that changed shape, a query that reads too many rows. The comment over
the failing test is the rule and its reason. A list, a baseline or `contract.json` is
never edited just to get past one: decide what the change is, and say which and why in
the commit.

## Judgment the checks cannot make

- **UI is held to a high standard, above the implementation.** A change that works but
  looks unconsidered is not done. A clickable thing looks clickable. Nothing moves that
  the user did not move. Stacked elements share one rhythm. Controls repeated on every
  row are quieter than ones that appear once. Phone width and dark mode are real
  targets: check both breakpoints and both themes, and assume a filename, an address or
  a tag list is unbounded. Verify in the browser and show a screenshot.
- **Actions are `Button`s, navigation is links, and destructive actions go through
  `Confirm`**, which names the blast radius first (how many notes, which notebook).
  Red and green never share a box.
- **When a decision has a trade-off, name it and pick.** Push back on a fix that treats
  a symptom.
- **Comments say why, and what was tried and rejected**, for the reader about to change
  the code.
- **Queries are judged by rows read on an archive** (about 13K notes and 3 GB, mostly
  PDFs), not by whether they return the right rows. A new query gets a bound in the
  rows-read test.
- **A page stays on the build it loaded.** When the contract test asks, judge whether a
  page from the previous build still works (`pnpm compat:update`) or not
  (`pnpm compat:bump`). Prefer keeping the old shape working.

## Real notes stay out of the repo

The notes this is built against are someone's private archive. Nothing from them goes
into code, tests, fixtures, comments, commits or PR text: not a title, a filename, a
notebook or tag name, a person, an address or an amount. Keep the shape of what broke
and invent the content (`Acme`, `example.com`, `Report (final) v2.pdf`).

## Commits

Atomic, one logical change each, as you go, each one building and typechecking. The
subject is a plain sentence saying what changed for the user ("Show where a dragged file
will land."); the body says what was wrong and why this fixes it. Stage only the files
this session touched. Push and open a PR only when asked, or when the work started from
a Linear issue (Android and iOS changes stop at the commit even then: they prove
themselves only on a device). No em-dashes, in commit and PR text as in the source: the
check reads the files and cannot read those.

## What is the user's, not yours

- **Production is never wiped or written to for a test.** Ask before wiping a local
  database, every time.
- **Dev servers:** `curl` the port before starting one; one already up is the user's.
  One you start, start with the preview tools, leave up while the work is under review,
  and name its address at the end of every response until you stop it. Ports come from
  `node scripts/ports.mjs`, never from memory.
- **Never launch the Android emulator; ask before booting an iOS simulator.** On both,
  the green icon is the release build signed in to production: drive only the debug
  build (orange, amber), and check which instance it points at before creating
  anything. Never tap by guessed coordinates.
- **Ask before adding a dependency.** Updates are by hand; `DEPENDENCIES.md` names what
  is held back and why.
- **No `ANALYZE` or `PRAGMA optimize` on production**, by hand or otherwise.
