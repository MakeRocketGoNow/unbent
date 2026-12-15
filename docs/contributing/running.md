# Running things: dev servers, worktrees, the emulator and simulator, Play

These sections were in `AGENTS.md` until 2026-12-15 and are unchanged but for their
place: comments across the code still cite them as "AGENTS.md" by heading or rule number,
and the headings are the same here. They left that file because it is read into every
agent session whole, and a trial (three sets of instructions, three runs each, one task
across the store, the API and a settings page) scored the same with 4 KB of it as with 91.
Read the part for the area you are changing; nothing reads it for you.

## Running things

**Nothing runs that the user has not been told about.** The rule used to be "stop everything
when you're done", after sessions left servers behind with no sign they were there. That
fixed the wrong half: the server was then always down in the middle of a session, just when
the work was ready to be looked at. The trouble was never that something was running; it
was that nobody knew.

- **A dev server you started for the work stays up** while the work is open to review, so
  the user can open the change without asking for it back.
- **Say so at the end of every response while it is up**, in one line: that it is running,
  its address (the port `pnpm dev` printed, not an assumed one), and which checkout it
  serves. Every response, not only the one that started it: the line is how it gets
  cleaned up, and a server mentioned once is a server forgotten.
- **Stop it when the user says they are done**, when the branch is merged or abandoned, or
  when asked. `worktree-down` is how. Say that it is stopped.
- **Start it with the preview tools**, so the session holds a handle on it. Still never
  `nohup`, never a detached `&` from `bash`, and no watchers, one-off HTTP servers or
  anything else left behind: those are stopped in the turn that started them.

The dev server is usually the user's, on :5173 (web) and :8787 (API): those are the *main
checkout's* ports. **Check before starting your own:**

```bash
curl -s -o /dev/null -w "%{http_code}" http://localhost:5173/
```

If it's already up, use it, and leave it as you found it: it is not yours to stop. Use the
browser preview tools rather than `bash` for anything server-shaped.

From a worktree the ports are different and derived: `pnpm dev` prints them on its first
line, and `node scripts/ports.mjs` answers without starting anything. Never assume 5173,
and don't cache the answer either: a worktree's pair is derived from its name but these
bands belong to the whole machine, so when something else is already on one, `pnpm dev`
steps to the next free pair and says `(its usual pair was taken)`. The line it prints is
the truth; the derived pair is only where it started looking.

### Working from a git worktree

Branch work often happens in a worktree beside the main checkout: prefer one over
switching branches in place, so the user's checkout and dev server stay where they are.

**Branch off a freshly synced `main`.** A local `main` is stale as often as not, and a
branch cut from it starts behind, which shows up later as conflicts or as a review of code
that was already changed on `origin`. Fetch first and branch from the remote ref, rather
than assuming the local one is current:

```bash
git fetch origin
git worktree add -b <branch> <path> origin/main
```

The Worktrees section of `docs/development.md` has the rest of the mechanics. **Run
`pnpm worktree:setup` once in a new worktree**, before anything else. `git worktree add`
brings tracked files and nothing else, so until then the worktree has no `.dev.vars` (the
Worker starts with no `BETTER_AUTH_SECRET` and no OAuth credentials), no dependencies, and no
local database. The setup script copies those across and seeds D1 and R2 from the main
checkout, then prints the ports.

A Claude session that starts in a worktree does this for itself: the `SessionStart` hook in
`.claude/settings.json` runs `scripts/worktree-autosetup.sh`, which calls
`pnpm worktree:setup --fresh` when the worktree has no dependencies or no local D1 yet, and
does nothing in the main checkout or in a worktree already set up. `--fresh` always: an
empty database, not a copy of the user's notes; copying the real corpus stays a command a
person runs on purpose. Its output is in the session's context, so check it for the ports
rather than assuming the setup still needs doing.

The desktop app runs that hook in the main checkout, not the worktree. It starts a
worktree's session with `--project-config-root` naming the main checkout, so what runs is
the main checkout's `.claude/settings.json` and its copy of the script, with the main
checkout as the working directory and as `CLAUDE_PROJECT_DIR`; the session's own folder
reaches a hook only as `cwd` in the JSON on its stdin. Two things follow for any hook here.
It takes its folder from that `cwd`, never from `pwd`, `git rev-parse` or
`CLAUDE_PROJECT_DIR`: reading its working directory is how the autosetup saw the main
checkout and did nothing for every new worktree from 2026-09-30 to 2026-10-17. And a
change to a hook or to the settings reaches desktop sessions only once the main checkout
has it, so try one by handing the script the input it will get, from the main checkout:

```bash
cd <main checkout> && echo '{"cwd":"<worktree>"}' | WORKTREE_AUTOSETUP_DRY_RUN=1 <worktree>/scripts/worktree-autosetup.sh
```

The app also clones the main checkout's root `node_modules` into a new worktree within a
few seconds of the session starting, but no workspace's: it looks for workspaces in
`package.json`, and pnpm keeps them in `pnpm-workspace.yaml`. A root `node_modules` is no
sign of an install; `apps/*/node_modules` is. A session that finds `wrangler` or `vitest`
missing all the same can read what the hook did in its own transcript
(`~/.claude/projects/<folder>/<session>.jsonl`): a `SessionStart` entry of type
`hook_success` or `hook_non_blocking_error`, or none at all when the script left without a
word. What the app copied and seeded is in its own log, `~/Library/Logs/Claude/main.log`,
under `worktreeDepSeed`.

`pnpm dev` in a worktree runs *both* halves on that worktree's own pair, so the branch's
API code is what answers and its notes and auth config are the worktree's own, not the
main checkout's Worker on :8787. That is a change from how this used to work; there is no
longer a reason to point a worktree's Vite at someone else's API.

The state a worktree starts with is a copy taken at setup time, so the two databases drift
apart from there. Don't expect a note created in one to appear in the other, and don't
reach for `--persist-to` to share them: two Miniflare processes on one SQLite file is not
something Miniflare promises to survive.

`.claude/launch.json` is untracked and written per checkout by `scripts/dev.mjs`, so the
preview tool's `unbent` entry starts and opens whichever checkout you are in.

That last part depends on the session having *started* in this directory. The preview tool
resolves its project root once, when the session begins, and switching into a worktree
partway through moves the shell without moving it, so `preview_start` reads the main
checkout's `launch.json` and reports a conflict on :5173 that has nothing to do with the
branch. There is nothing to fix in the repo when that happens, and deleting the main
checkout's file only breaks the preview there too. Start the session in the worktree if
you want the preview tool, and otherwise run `pnpm dev` and drive the printed URL directly.

To point the API suites at a worktree, pass both origins: `API_URL` is the Worker,
`APP_URL` is the SPA origin the tests send as `Origin`:

```bash
API_URL=http://localhost:8817 APP_URL=http://localhost:5217 \
  pnpm --filter @unbent/api exec vitest run test/isolation.test.ts
```

### The Android emulator is the user's: never launch it yourself

**Do not start an emulator.** `pnpm android:build` builds, installs and launches the debug
app; `pnpm android` launches what is already installed. Both boot an AVD only if none is
running, and that fallback is for a human at a keyboard, not for you. If `adb devices` is
empty, **stop and ask the user to start it** from Android Studio's Device Manager or by
running those scripts in their own terminal.

An emulator launched from an agent's shell has no macOS GUI session. It looks fine (it
renders, it boots, `adb` input works, screenshots come back), so it is easy to believe it
is healthy. But its window silently discards every real mouse click, logging
`skipping QEventPoint ... : no target window`. The user is left with an emulator that
ignores them while you report success from `adb`. If you find that line in the log, the
emulator was started wrong; it cannot be fixed from here, only relaunched by the user.

The scripts pass `-no-snapshot-save` deliberately, and the flag is load-bearing in both
directions: it *loads* the saved `default_boot` snapshot, which is where the emulator's
signed-in session lives, and does not write over it on exit. Hand-rolling the launch
inverts both halves. `-no-snapshot-load` cold-boots to a signed-out app, and without
`-no-snapshot-save` the emulator then overwrites `default_boot` on quit with that
signed-out state. That trades a working, signed-in emulator for one that has to be set up
again, and there is nothing to roll back to afterwards.

The AVD is `Pixel_9_API_36` (`AVD_NAME` overrides it). Take it from the scripts rather than
inferring it from what is installed or when files were last touched.

Two builds sit side by side on the device. The **orange** icon is
`com.makerocketgonow.unbent.debug`; the **green** one is `com.makerocketgonow.unbent`, the release build,
which is signed into **production**. Drive the debug one. Never tap through the release app.
A stray tap there writes to the user's real notes.

And do not navigate by guessing coordinates. Blind `adb shell input tap` calls land on
FABs and list rows and create notes nobody asked for. Read the bounds first:

```bash
adb shell uiautomator dump /sdcard/ui.xml && adb shell cat /sdcard/ui.xml
```

Everything past sign-in and the share sheet is the site in a WebView, so most of what is on
screen is a page. Debug builds turn on WebView debugging: `chrome://inspect` on the Mac
lists the app's page, where its DOM, console and network can be read like any tab's.

### Sample notes, and shooting the app

**Check which instance the app is pointed at before creating anything.** The debug build
stores an instance per install and it is often `https://unbent.app`, the user's real
notes. App settings shows the address (the site's Settings → App settings inside the app,
or a long-press on the launcher icon) and so does the sign-in screen's footer. Prefer a
local instance for anything that writes.

`pnpm seed:demo` creates `demo@example.com` on this checkout's dev server and fills it with
`packages/seed/`: ten presentable notes, five notebooks with every kind of custom field and
invented records in each, receipts with PDF and image scans whose text is searchable, the
cases that have broken a layout before, a few notes in the trash, and three hundred
generated notes for volume. Load it before trying a change to fields, tables, search or
the list, rather than making notes by hand. It is idempotent, so re-running updates rather
than duplicates; `--reset` clears the account's notes first, `--small` loads only the ten
presentable notes, and `--url` aims it somewhere else on localhost. It refuses any host that is not loopback, because it signs up a password
written down in the script. Sign-up works because `pnpm dev` passes
`ALLOW_TEST_CREDENTIALS=1` to the Worker: local only, see `passwordEnabled` in
`apps/api/src/auth.ts`.

Point the app at that instance from App settings → Unbent address, or the sign-in screen's
Change. Use `adb reverse tcp:<port> tcp:<port>` and the plain `http://localhost:<port>`;
the dev servers bind loopback, so `10.0.2.2` does not always reach them, and a worktree's
port is not 5173 (`scripts/ports.mjs`).

**Switching the address needs a sign-in on the new instance, and keeps the old one.**
Sessions are stored per origin: a debug app switched from production to a local instance
asks for a sign-in there, and switching back finds the production session where it was
left. Say which instance the app is on when you hand it back.

Store screenshots must not show the debug name. `resValue("string", "app_name", …)` in
`apps/android/app/build.gradle.kts` makes the debug build "Unbent (debug)"; set it to
"Unbent" for the build you shoot, then **revert it and confirm `git diff` on that file is
empty**. Existing assets and the full recipe are in `apps/android/store/`.

`adb exec-out screencap -p > shot.png` captures without a temporary file on the device.
`uiautomator dump` returns empty while the app is mid-animation or busy: let it settle
rather than treating the empty file as a missing element.

**The features page's pictures and clips are made by a script, never by hand.**
`pnpm shoot:features` (`scripts/shoot-features.mjs`) drives a headless Chrome through the
scenes `/features` shows, against this checkout's dev server with the demo library
loaded, in both themes, and writes `apps/web/public/features/`. A change that moves a
control or a layout the page shows is a reason to shoot *the scenes it touched* again
(`pnpm shoot:features table views`; `--list` names them) and commit what changed; a page
of stale pictures is worse than one with none. Not the whole set: every file a run writes
is new bytes in the history for good, the four clips are two thirds of the eight
megabytes, and a clip is never byte-identical twice (the frames' timing, the typing's
pauses and Auto-fill's answer all vary), so a full reshoot costs every clone that much
whether or not anything visible changed. The front page's two screenshots in
`public/front/` predate the script and are still hand-made. To see the public pages on a
local instance at all, set `FRONT_PAGE=1` in `apps/api/.dev.vars` and restart `pnpm dev`
(wrangler does not reload that file): without it `/`, `/features` and `/why` send a
visitor to the sign-in screen, and a signed-in one to their notes.

### The iOS simulator: ask before booting, and know which instance it is on

`apps/ios` is the site in a `WKWebView`, the Android app's shape; `docs/ios.md`
says how it is built. `pnpm ios:build` builds, installs and launches the debug build and
`pnpm ios` launches what is installed. Both boot a simulator only when none is running, and
that fallback is for a person. If `xcrun simctl list devices booted` is empty, **ask
before booting one**, and say which you would boot. A simulator is less fragile than the
Android emulator (one booted from a shell works) but it is still the user's machine and
their screen.

The two builds sit side by side here too. The **amber** icon is the debug build,
`com.makerocketgonow.unbent.debug`; the **green** one is the release build. Drive the debug
one, and **check which instance it is on before creating anything**: it opens
`https://unbent.app` until told otherwise, which is the user's real notes. The sign-in
screen's footer and App settings both show the address. A simulator shares the Mac's
loopback, so a local instance is plain `http://localhost:<port>` with nothing to forward.

**Read the port again every time a server is started.** A worktree's pair moves when
something else is on it, and while this checkout's server is stopped another session's can
take the pair it had. An app left pointed at the old port is then talking to someone else's
instance: it happened while the first version of this app was being tested, with the app
signing itself out because that server did not know its session. `node scripts/ports.mjs`,
then App settings.

The service worker only runs from the built site: `pnpm build`, then point the app at the
Worker's port (`API_PORT`), not Vite's. Stopping the dev server is how to take the
connection away from an app on localhost; the app should relaunch into the note list.

Things that cost time once:

- **Sign in with the seed's password, not a code, if you want the password to keep
  working.** `seed:demo` makes its account with a password and an unverified address.
  Signing in to it with an emailed code verifies the address, and the password set before
  that stops working: the account's credential row and its earlier sessions are gone
  afterwards. From then on the account only signs in by code, and `seed:demo` cannot sign
  in to it at all.
- **Typing through a simulator tool counts as a hardware keyboard**, so iOS keeps the
  on-screen one down and shows only the bar above it. What the keyboard does to the layout
  (whether the editor's toolbar sits on the keys) has to be looked at in the Simulator
  window with I/O ▸ Keyboard ▸ Connect Hardware Keyboard off, or on a phone. Say so rather
  than reporting it checked.
- **A screenshot taken straight after a tap can be the frame before it.** Wait a moment,
  and prefer `xcrun simctl io booted screenshot <file>`.
- **The page's errors go to the unified log** in debug builds:
  `xcrun simctl spawn booted log stream --predicate 'process == "Unbent"'`. The web view is
  also inspectable from Safari's Develop menu.
- **A share is three processes, and only one of them is yours to watch.** The extension
  stages and sends one request; the system's uploader sends it; the app is launched in
  the background with the answer and sends the files. The Worker's log shows the `POST`
  then each `PUT`, and the capture's directory
  (`xcrun simctl get_app_container booted <bundle id> groups`, then `shares/`) is empty
  once it has finished. `xcrun simctl addmedia booted <file>` puts a photo in Photos to
  share. A tap injected by a tool does not open a notification in Notification Center;
  say so rather than reporting the tap checked.
- **The instance pref is in the App Group's defaults, not the app's.** `simctl spawn …
  defaults write` makes a domain nothing reads. Use App settings, or edit
  `Library/Preferences/<group>.plist` in the group's container with the app terminated,
  then `xcrun simctl spawn booted killall cfprefsd`.
- **`Config/Info.plist` is preprocessed.** A `//` in it is a comment and an apostrophe is
  an unfinished character; either breaks the build with an error about neither.
- **Anything `deinit` touches must already exist.** A lazy property first read there is
  built by an object that is being freed, and one holding a weak reference to it ends the
  app. Signing out crashed this way until the export streams were made in `init`.

### Three keys sign this app, and Google has to know all of them

Debug builds use the local debug keystore, uploads are signed with the release key in
`~/.config/unbent`, and **Play re-signs every bundle with its own App Signing key**, so
what users install is signed by a certificate that never existed on this machine.

Anything keyed on a signing certificate therefore needs the Play key registered too, not
just the upload key:

- **The `ANDROID_ASSET_LINKS` secret on the Worker**, which is what the instance serves at
  `/.well-known/assetlinks.json`: SHA-256, or App Links open in a browser instead of the
  app, and passkeys stop being offered. It is a per-deployment secret rather than a file,
  because a fork's instance must not vouch for this repository's app; put it on production
  with `wrangler secret put`, and the `ANDROID_ASSET_LINKS` repository secret carries it to
  the dev instance and previews.
- **The Android OAuth client**, in the Google Cloud console: SHA-1. When it is missing,
  Google refuses to issue an ID token and Credential Manager reports `NO_CREDENTIAL`,
  which is indistinguishable from a phone with no Google account. Sign-in appears broken
  only in the store build; every local release build works, because the upload key *is*
  registered.

Both fingerprints come from the app's App signing page in Play Console: search the console
for "app signing" rather than following a menu path, which has moved more than once. Take
them from the **Classical key** column; the post-quantum one beside it is a beta that
neither the OAuth client nor Digital Asset Links accepts. Registering the upload key alone
is the trap: it makes every build you can test locally work.

### Shipping to Play

Pushes to `main` that touch `apps/android` build a signed bundle and release it to the
closed testing track: once Play's review passes, the track's testers get it as an
ordinary update with nobody pressing anything. Production is never reached from CI. A
production release is a testing build promoted by hand in Play Console, after a pull
request that bumps `versionName` and starts the release note over: the steps are in
[the store README](../../apps/android/store/README.md#releasing-to-production). Holding testing
builds for a person to release again is a one-word change (`status: draft` in
`.github/workflows/android.yml`).

Never build a bundle by hand for Play. A local build gets `versionCode = 1`, which Play
rejects as a duplicate; CI takes the run number, which is unique and always rising.

The publish needs `PLAY_SERVICE_ACCOUNT_JSON` alongside the keystore secrets, and skips
cleanly without it. All five live on the `play` Environment, which accepts only `main`,
never on the repository: a pull request runs its own copy of the workflow, so a repository
secret is one any branch can read, and the upload key is the one secret here that cannot be
rotated by redeploying. Set them with `--env play` (`gh secret set ANDROID_KEY_PASSWORD
--env play`); one set without it lands back on the repository. Pull requests run only the
`build` job, which holds none of them. Play also requires **one bundle uploaded by hand** before the API will
accept any: a brand new app or a renamed `applicationId` has to be primed that way once.

**A change someone would notice on their phone updates the release note in the same pull
request**: `apps/android/store/whatsnew/whatsnew-en-US`. CI uploads that file as the build's
"What's new", so a change without it ships under the previous note, and nothing is typed
into Play Console by hand. Write it for the person holding the phone, not as a commit
subject, and keep it under Play's 500 characters. The note covers everything since
`versionName` last changed: add to it, and start it over when the version is bumped. A
refactor, a test, or a fix nobody saw changes nothing there. The rest is in
[the store README](../../apps/android/store/README.md#release-notes).

## Verifying

Verify UI changes in the browser and show the result: don't ask the user to check
manually. Screenshot the change, and confirm computed styles when the point of the change is
visual. Test both breakpoints when layout is involved.

`pnpm --filter @unbent/web test`, `pnpm typecheck` and `pnpm check:conventions` all need to pass. Don't mutate the
user's real data to test a control; if you do it by accident, put it back and say so.

`apps/android` is outside the pnpm workspace: `pnpm -r` silently skips it, so nothing above
verifies it. It is checked with `cd apps/android && ./gradlew test`, which needs no device.
`apps/ios` is outside it too: `swift test --package-path apps/ios/Packages/UnbentCore` runs
its unit tests on the Mac with no simulator, and `xcodebuild -project
apps/ios/Unbent.xcodeproj -scheme Unbent -destination 'generic/platform=iOS Simulator'
build` proves the app and its Share Extension compile without booting one.
The app is the site in a WebView, so almost every UI change belongs in `apps/web` and
reaches the phone on deploy. Check it at phone width and inside the app: Back, the system
bars and the keyboard are the app's, not the browser's. What stays native is the sign-in
screen, the share sheet and App settings, and the UI rules in this file apply to those
Compose screens, and to the iOS app's SwiftUI ones in `apps/ios/Packages/UnbentUI`, as much
as to the site.

## The local database is disposable, but ask

Wiping local notes during development is fine and has been offered explicitly. **Ask first
every time**: a local database may hold a copy the user is in the middle of looking at, and
the state may have changed since the last conversation. Production is never wiped or
re-imported; the account on unbent.app is the user's real archive, and what is in it stays. "The database" is D1 and the note
stores under `.wrangler/state/v3/do/` together; `db:reset` and `reset:local` clear both.

That corpus is ~3 GB and ~13K notes, mostly PDFs: this is a paperless-office use case.
Performance assumptions should hold at that scale, not at the scale of a dev database with
90 notes.
