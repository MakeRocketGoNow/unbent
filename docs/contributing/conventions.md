# Conventions: UI, comments, commits, and what stays private

These sections were in `AGENTS.md` until 2026-12-15 and are unchanged but for their
place: comments across the code still cite them as "AGENTS.md" by heading or rule number,
and the headings are the same here. They left that file because it is read into every
agent session whole, and a trial (three sets of instructions, three runs each, one task
across the store, the API and a settings page) scored the same with 4 KB of it as with 91.
Read the part for the area you are changing; nothing reads it for you.

## The bar for UI work

**This project is held to a high UX standard. Assume the UI matters more than the
implementation.** The most common feedback in this repo's history is that something works
but doesn't feel right: spacing that is "really inconsistent", a control that is "not
obvious", an interaction that is "janky", an action that "should be aligned right". Budget
real time for this. A change that functions but looks unconsidered is not done.

Some things that have been asked for repeatedly, so start from them:

- **Make affordances obvious.** If a control is clickable, it must look clickable. "It's not
  obvious that tags is clickable" and "you have to know that you're clicking in an invisible
  area" were both bugs worth fixing properly, not with a tooltip.
- **Actions are buttons; navigation is links.** See [Buttons](#buttons) below.
- **Nothing should jump.** When a control opens an editor, the editor appears where the
  control was, not somewhere else on the row. Motion the user didn't ask for reads as jank.
- **Rhythm over local fixes.** Vertical spacing gets judged as a whole. When several elements
  stack, give them one rhythm instead of tuning each gap until it looks acceptable alone.
- **Mobile is a real target, not a fallback.** A large share of this project's UI work has
  been phone layout. Check every change at both breakpoints. Long content (an email
  address, a filename, a tag list) must be assumed unbounded; it has broken the layout more
  than once.
- **Dark mode is a real target too.** Both themes are defined in `styles.css`. A dark
  rule keys off `[data-theme='dark']` on `<html>` (see `apps/web/src/theme.ts`), never
  `prefers-color-scheme`, which would follow the device past Settings › Appearance.
  `--bad` is a light salmon in dark mode, so anything filled with it needs dark text,
  not white.
- **Red and green do not share a box.** A red border around a green button reads as
  Christmas, and as a warning about something safe. See
  [Destructive actions](#destructive-actions).
- **Density belongs to the content.** Controls that repeat on every row of a list should be
  quieter than controls that appear once per view.

When a UI decision has a real trade-off, say so and give a recommendation. Asking for "an
unbiased opinion" as "a principal frontend engineer and expert UX designer" is a recurring
request here: the useful answer names the trade-off and then picks, rather than listing
options. Push back when the proposed fix treats a symptom; that has been welcomed.

## Buttons

Use the `Button` component (`apps/web/src/components/Button.tsx`) for anything that *does*
something. Do not style a `<button>` as a link.

A link navigates and can be middle-clicked, opened in a new tab, and copied. A button
changes something and can do none of those. Drawing one as the other, which this codebase
did with `<button className="link">`, gives a control no padding, no hit area beyond its
text, and a hover underline promising a navigation that never happens. It teaches people to
distrust both.

```
variant="primary"     Filled. The one thing a view is for. At most once per view.
variant="secondary"   Outlined. A real action that isn't the main one. The default.
variant="quiet"       No border until hover. For actions in dense rows and toolbars.
tone="danger"         Destructive. Layers onto any variant.
size="small"          Denser, for rows and toolbars.
size="large"          44px tall, for the few actions of a state that stands alone.
```

`variant` is how loud, `tone` is what it does. They are independent. "Delete forever" in a
list row is `quiet` + `danger`; "Empty trash" in a confirm is `primary` + `danger`. This is
the same `tone` vocabulary `Confirm` uses for its actions.

Genuine navigation stays a `<Link>` or `<a>` and should look like one. `Button` deliberately
does not render anchors.

The one exception is a view's or a state's single call to action that navigates: it may
be a `<Link>` wearing the button classes (`btn btn-primary` when it is the thing the view
is for, `btn btn-secondary` when it is only the way out). It is still a real link (it
middle-clicks, opens in a new tab and copies) and only borrows the button's shape.
`FrontPage`'s sign-up and `EmptyLibrary`'s import are filled; `NotebookMissing`'s "Show all
notes" is outlined. That is the stylesheet lending a link a shape, not a reason for
`Button` to render anchors.

`pnpm check:conventions` holds both halves of this: a `<button className="link">` and a bare
`.primary` fail it. The backlog it counts is two link-styled buttons in `Import`.

## Icons

Icons come from [lucide](https://lucide.dev), and every one of them passes through
`apps/web/src/components/icons.tsx`. Import the named components from there (`TagIcon`,
`CalendarIcon` and so on) and never `lucide-react` directly from a component. The file is
the single seam: it fixes each icon's size against what it sits beside (a lone control in a
44px target, a label beside a row of text, a cross inside a chip), and it is the one place
to change if the library ever changes again.

They were hand-drawn until the fifteenth. The first dozen were a few straight lines each,
which no library would have drawn better; the tag and the calendar were traced from
Android's drawables by eye, which is exactly the work an icon set exists to save, and the
next feature wanted eight more. lucide's defaults are the geometry the hand-drawn set
already had: a 24×24 box, `currentColor` at stroke width 2, round caps and joins, so the
switch changed no pixels that mattered.

The editor toolbar's own glyphs still go through `ToolbarIcon` with paths, deliberately:
bold, italic and the rest are letters in that toolbar, and the few real icons beside them
are drawn to match those letters rather than a library's weight.

Don't add a second icon library, and ask before adding any other dependency.

Updating one is done by hand, not by Dependabot: read [DEPENDENCIES.md](../../DEPENDENCIES.md)
first, which names every version held back and why, and add to it when you hold one.

## Tooltips

A control's tooltip is `data-tip`, not `title`. `apps/web/src/tooltips.ts` listens once on
the document and draws every `data-tip` in the app's own bubble after a short rest, at once
for the next control in the same sweep, on keyboard focus, and never on touch. A native
`title` waits over a second, every time, which made a row of icons a guessing game.

Every icon-only control gets one, alongside its `aria-label`: the tip is drawn, the label
is the name. The one exception is the × inside a chip: the chip already names what it
removes, and a bubble on every chip's cross in a row of them would be noise. A tip that
says more than the name (why a control is faded, above all) must be read out too:
`Button`'s `tip` prop writes `data-tip` and `aria-description` together, and a raw
`<button>` sets both itself. A disabled button cannot be focused, so a reason that is only
drawn never reaches a screen reader. `data-tip-side="right"` puts it beside a control in a
column of them, like the rail's strip. `title` stays only on text an ellipsis may cut
short, where a fast bubble would flash over every row a pointer crosses.

## Destructive actions

Every destructive action goes through the `Confirm` component. It is inline, not modal, and
that is deliberate: every confirmation here is about something specific on screen (a named
notebook and its note count, a trash with a number in it) and a modal covers the very thing
being decided about.

Name the blast radius before the user commits: how many notes, which notebook, what happens
to attachments. `Confirm` weights its actions by position, so a destructive action passed
after a safe one demotes itself automatically: pass them in the right order and don't
override the classes.

Red and green never share a box. A confirm's border takes the tone of the action it
offers (the first one): red when that action destroys something, green when it is the
primary, plain when it is neutral. So "Keep 9 KB on this device?" is bordered green, and
"Delete this notebook?" red. `Confirm` works this out itself (`borderTone`), which is why
nothing is passed for it: don't override its classes, and don't hand-roll a confirm-shaped
box with a border of your own. The border used to be red for every question, and a warning
colour around a safe action was the bug.

## Comments

Comments here explain **why**, and they are unusually thorough: read a few before writing
any. The house style records the decision and the alternative that was rejected, so the next
person doesn't re-litigate it or silently undo it. `Rail.tsx`, `OverflowMenu.tsx` and
`Confirm.tsx` are good examples.

Write them for the reader who is about to change the code. If a line looks arbitrary and
isn't, say why. If something was tried and didn't work, that belongs in the comment.

## Real notes stay out of the repo

**This repository is source-available; the notes it is built against are private.** The real
corpus (the Evernote export, the notes on unbent.app, anything read through the MCP tools,
a screenshot or a pasted bug report) is someone's personal archive. Nothing from it goes
into anything that gets pushed: code, tests, fixtures, comments, docs, commit messages, PR
titles and descriptions, or review comments.

That is broader than it sounds. A filename, a note title, a notebook or tag name, a person's
or business's name, an address, an amount: any of them can say something about someone's
life they never chose to publish. A commit message is as public and as permanent as the
code, and harder to take back: rewriting history on `main` is a much bigger job than
editing a file.

When a real note is what exposed a bug, keep its *shape* and invent the content. What
matters to a parser is "capitals with a parenthesized word in the middle, inside an
angle-bracket destination", and `SAMPLE INVOICE (ACME) Final Copy.pdf` proves that as well
as the original did. In prose, say "an imported PDF" or "a note in the real corpus" rather
than quoting it. Prefer placeholders that are obviously made up (`Acme`, `example.com`,
`Report (final) v2.pdf`) over ones that merely sound plausible.

If you find real content already in the repo, say so rather than quietly working around it.

## Commits

Atomic commits, one logical change each. This has been asked for explicitly and more than
once.

The subject line says what changed **for the user**, in plain language, as a sentence:

> Let the editor's PDF page count expand to show every page.
> Keep the divider under the pointer while dragging
> Show where a dragged file will land.

Not `feat(editor): add PDF expansion`. The body explains what was wrong before, what the
change does, and any non-obvious reasoning: the same "why" standard as the comments.
Describe the case that broke without quoting a real note; see
[Real notes stay out of the repo](#real-notes-stay-out-of-the-repo), which applies to PR
descriptions as much as to commits.

**Commit atomically as you go.** Don't accumulate a session's work into one commit at the
end, and don't wait to be asked for each one: when a logical change is complete and
verified, commit it. Each commit should stand on its own: the tree builds and typechecks at
every one, not only at the tip.

Stage only what this session touched. A working directory often carries edits from another
terminal or an unfinished task, and `git diff` cannot tell those apart: only the session
can. Prefer explicit paths over `git add -A`, and if `git status` shows files you didn't
touch, leave them and say what you skipped.

The user also has a `msg-and-commit` skill for the same job on demand, which scopes a
message to the session's changes. It lives in their environment, not in this repo, so it
may not be available to you: the rule above is the same either way.

**Pushing is still on request.** Committing as you go is the default; pushing and opening a
PR are not. Don't push unprompted.

The exception is work started from a Linear issue: asking for an issue to be fixed is asking
for the PR, so push and open one once the change is verified, then move the issue to In
Review. Stop at the commit only when the change is one the user will want to try locally
before review: in practice, Android and iOS changes, which only prove themselves on a
device. Web, API and docs changes are verified in the browser and the test suites, and go
straight to a PR. The `fix-linear-issue-cloud` skill carries the full loop.
