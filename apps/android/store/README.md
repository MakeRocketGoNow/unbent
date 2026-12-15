# Play Store assets

Everything the Play Console store listing asks for, and how it was made.

## What is here

| File | Play field | Spec |
| --- | --- | --- |
| `listing.md` | App name, short and full description | 30 / 80 / 4000 chars |
| `icon-512.png` | App icon | 512×512 PNG, ≤1 MB |
| `feature-graphic-1024x500.png` | Feature graphic | 1024×500 PNG, ≤15 MB |
| `screenshots/` | Phone screenshots | 1080×2424, native Pixel 9 |
| `screenshots-9x16/` | Phone screenshots | 1080×1920, padded to exactly 9:16 |
| `whatsnew/` | Release notes | 500 chars per locale, uploaded by CI |

## Release notes

`whatsnew/whatsnew-en-US` is what shows under "What's new", for testers and, once the build is
promoted, on the public listing. CI passes the directory to the publish step, so editing that
file *is* how the note changes: nothing is typed into Play Console by hand, and a release
whose notes were not updated ships the previous ones.

The note covers everything since the last **production** release, because that is what
someone updating from the store gets. Each testing build between two production releases
adds to it; a production release bumps `versionName`, and the note starts over in the same
commit. Leave out what the site already delivered to everyone: the app is the site in a
WebView, so a web change reaches phones on deploy, not on update.

Write it for someone holding a phone: what is different for them, in their words. The commit
subjects are addressed to whoever changes the code next and make poor release notes.

One file per locale, named `whatsnew-<BCP 47>`: `whatsnew-de-DE` beside the existing one is
all German takes. Play's limit is 500 characters each, and CI does not check it: count with
`wc -m`.

## Releasing to production

CI never touches production. Every push to `main` that changes `apps/android` builds a signed
bundle and releases it to the closed testing track (`alpha`, `status: completed` in
`.github/workflows/android.yml`), so testers get each build once Play's review passes. A
production release is a testing build someone promotes by hand. The steps:

1. **Bump `versionName`** in `app/build.gradle.kts`. A minor version (0.2 to 0.3) for anything
   someone would notice, a patch (0.3.0 to 0.3.1) for fixes alone. The version code is not
   yours to touch: CI sets it to the run number.
2. **Rewrite the release note** in the same pull request, from the last production release
   (see above). The public listing's About this app panel names the version that is out, and
   Play Console's Production page names its version code.
3. **Merge.** CI releases it to closed testing as "`<run number>` (`<versionName>`)", with
   the note. Wait for Play's review, update from the testing track on a phone, and use it.
4. **Promote it.** In Play Console, open the closed testing track's releases and choose
   Promote release, then Production, on that build. A promotion carries the note across.
   Search the console for "closed testing" rather than following a menu path: they move.
   Check the version and note, choose a rollout percentage, save, and send the change for
   review.
5. **Check the listing** once Play's review passes (hours, sometimes days): the store page's
   About this app shows the new version.

Promoting is the way, rather than Production, Create new release, Add from library: a release
made from the library starts with no notes, and the note has to be pasted in from
`whatsnew/` by hand.

There is no workflow that releases to production, on purpose: the one person-made step is
the one that decides what the public gets, and making it a button in GitHub would only move
where it is pressed.

Upload `screenshots-9x16/`. Play's phone screenshot field asks for 16:9 or 9:16 (as of
November 2026), and a Pixel 9's 1080×2424 is neither, so that set is the same shots scaled
and padded with the app's own background colour, nothing cropped. `screenshots/` keeps the
native captures they are made from.

Both sets are 7 shots: over Play's minimum of 2, over the 4 at ≥1080 px needed to be
eligible for promotion, and under Play's limit of 8.

## The screenshots

Dark mode, in the order someone meets the app: their notes, one note, a scan filed by
Auto-fill, and the notebooks, views and fields that keep it all findable.

1. `01-notes-list.png`, All notes as a list: titles, previews, tags
2. `02-notes-grid.png`, the same notes as cards
3. `03-note.png`, one note open: notebook, tags, checkboxes
4. `04-new-scan.png`, a receipt scan just added, unfiled in the Inbox
5. `05-autofill.png`, the same scan after Auto-fill: titled, filed in Receipts, its fields
   filled, with the snackbar that says what changed and offers Undo
6. `06-notebooks-and-views.png`, the drawer: notebooks with counts, and Receipts' saved
   views under it
7. `07-field-filters.png`, filtering a notebook by its custom fields

There is no table view among them yet. They were shot while the table needed a wider
screen than a phone; it is drawn on a phone now, scrolled sideways with the name pinned,
and a shot of a notebook as its table belongs in the set the next time it is shot.

## How they were produced

Shot on the `Pixel_9_API_36` emulator against a **local dev instance** loaded with
`pnpm seed:demo`: no real account data. Everything in the demo library is invented.

The debug build is normally named "Unbent (debug)", which must not appear in a store
listing. For the shots, `resValue("string", "app_name", …)` in `app/build.gradle.kts` was
temporarily set to "Unbent", the app rebuilt and installed, and the change reverted
afterwards. **`build.gradle.kts` is unmodified in git**: check before committing.

To reproduce:

```sh
pnpm dev                 # note the port it prints; a worktree is not on 5173
pnpm seed:demo --reset   # the whole demo library: Receipts' fields and saved views are in the shots
adb reverse tcp:<port> tcp:<port>
```

Point the app at `http://localhost:<port>` from App settings → Unbent address (the site's
Settings → App settings inside the app, or the sign-in screen's Change), make the same
temporary rename, and capture with `adb exec-out screencap -p > shot.png`. The new address
needs its own sign-in; the session for the old one is kept for switching back. The fuller version
of all this is in `AGENTS.md` under "Sample notes, and shooting the app".

What else the shots need, and why:

- **Dark mode is the device's, not the site's.** `adb shell cmd uimode night yes` turns the
  system bars dark too, and the site follows the device while Settings › Appearance is on
  Auto. Setting the site to Dark alone leaves a light status bar over a dark page.
- **A clean status bar** comes from System UI's demo mode: `settings put global
  sysui_demo_allowed 1`, then `am broadcast -a com.android.systemui.demo` with `-e command
  enter`, a `clock` of `0941`, a full `battery` and `network`, and `notifications` hidden.
  `-e command exit` and `cmd uimode night no` put the emulator back.
- **Drive the page, not the screen.** Debug builds allow WebView debugging, so `adb forward
  tcp:9333 localabstract:webview_devtools_remote_<pid>` exposes the page to the DevTools
  protocol: navigate with `history.pushState`, press buttons with `click()`, and blur the
  editor so the keyboard stays down. Taps by coordinate land wherever the layout has moved.
- **Auto-fill needs a key** (`ANTHROPIC_API_KEY` in `apps/api/.dev.vars`), and the scan is
  a receipt invented for the shot, drawn with the seed's own `makePdf` and uploaded to a new
  note with no notebook. Put a `Date:` label on its date line: without one the model left
  the Date field empty twice. Capture within a second of the button settling, while the
  snackbar is still up; its 8 seconds are shorter than they sound on a busy emulator.
- **Purge the scans afterwards**, so the next run's list starts from the seed again.

## The graphics

`icon.svg` and `feature.svg` are the sources, rendered with `rsvg-convert`. The icon is a
pixel-faithful reproduction of the launcher icon as a launcher shows it: same white "U" path
and same `#2F6B4F` green as `res/drawable/ic_launcher_{foreground,background}.xml`, on the
whole square, where the launcher foreground scales the path by 72/108 because a launcher
shows only the middle of an adaptive icon. The web app's icons are renders of this file.
Re-render after any change:

```sh
rsvg-convert -w 512 -h 512 icon.svg -o icon-512.png
rsvg-convert -w 1024 -h 500 feature.svg -o feature-graphic-1024x500.png
```

## Age

The app is for people 18 and over, the same age the terms require. Two things hold that, and
they must agree:

- **Target audience and content** in Play Console is set to 18 and over only, so Play never
  lists the app as for children or teenagers and the Families policy does not apply.
- **The age gate** (`AgeGate.kt`) asks Google Play's Age Signals API for the person's age
  range each time the app starts (not when a running app is brought back to the screen),
  where Play reports that a law makes it share one: Texas now, California and Brazil from
  January 2027. California's AB 1043 counts what comes back as the developer knowing the
  person's age, so a range under 18 signs the phone out and keeps the app on a screen that
  says why, until Play reports 18 or over. Elsewhere nothing is asked, and nothing blocks
  when Play cannot be reached.

The Data safety form needs nothing for it: the library collects nothing, and the range never
leaves the phone. Test it with a build from an internal testing track; a sideloaded or debug
build is not owned through Play, so the API answers `APP_NOT_OWNED` and the gate lets it in.
