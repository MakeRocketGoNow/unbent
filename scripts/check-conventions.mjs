#!/usr/bin/env node
/*
 * The house rules a machine can hold, held by reading the tracked source. Each of these
 * was a paragraph in AGENTS.md first, and a paragraph is only as good as the reader's
 * memory of it: the rules below were all broken at least once by someone who had read
 * them. A rule here fails by naming the file and the line, with the reason beside it,
 * which is the paragraph delivered at the moment it is needed and to nobody else.
 *
 * Plain Node and `git ls-files`, no dependency: a linter was the other way to do this,
 * and it would have been a toolchain and a config to keep for a dozen patterns. Run with
 * `pnpm check:conventions`; CI runs it on every pull request, whatever the change
 * touches, because a rule about prose is broken by a docs-only change as easily as any.
 *
 * What already exists is not counted against a change. `conventions-baseline.json` is
 * the number of old cases per file for the rules that have a backlog; a count may fall
 * and may not rise, and a file that is not listed has none. `--update` rewrites it, for
 * the commit that took cases out (or, rarely, for one that argues a new case in its
 * message). A rule with no backlog has no baseline and no way round it but its allowlist
 * here, which is a diff a reviewer sees.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'scripts/conventions-baseline.json');
const update = process.argv.includes('--update');

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter((path) => path && existsSync(join(ROOT, path)));

const cache = new Map();
const read = (path) => {
  if (!cache.has(path)) cache.set(path, readFileSync(join(ROOT, path), 'utf8'));
  return cache.get(path);
};

/*
 * Comments out, so a rule can be explained beside the code it governs without tripping
 * itself. Naive about strings on purpose, as `guards.test.ts` is: a `//` inside one ends
 * the line early, which only ever hides a match and never invents one. Line breaks are
 * kept so a reported line number is the file's own.
 */
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ''))
    .replace(/\/\/.*$/gm, '');

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const isTest = (path) => /\.test\.[cm]?[jt]sx?$/.test(path) || /(^|\/)test\//.test(path);
const TEXT = /\.(ts|tsx|js|mjs|cjs|css|md|mdc|json|yml|yaml|sh|kt|kts|swift|html|xml|toml|txt)$/;

/** Every match of `pattern` in the files `select` picks: `{ path, line }` each. */
function matches(select, pattern, { stripComments = true } = {}) {
  const found = [];
  for (const path of tracked) {
    if (!select(path)) continue;
    const text = stripComments ? code(path) : read(path);
    for (const match of text.matchAll(pattern)) found.push({ path, line: lineOf(text, match.index) });
  }
  return found;
}

/*
 * An opening tag up to the attribute in question. `=>` is let through because an
 * `onClick={() => …}` before the attribute would otherwise end the tag at its arrow.
 */
const inTag = (tag, attribute) =>
  new RegExp(`<(?:${tag})\\b(?:[^>]|=>)*?\\s${attribute}`, 'g');

// Spelled by its code point, so this file passes its own first rule.
const EM_DASH = String.fromCodePoint(0x2014);
const webSource = (path) => path.startsWith('apps/web/src/') && /\.tsx?$/.test(path) && !isTest(path);
const apiSource = (path) => path.startsWith('apps/api/src/') && path.endsWith('.ts') && !isTest(path);

/**
 * `ratchet` rules have a backlog and are counted per file against the baseline.
 * `only` rules have none: the pattern may appear in the files listed and nowhere else.
 */
const RULES = [
  {
    id: 'em-dash',
    why:
      'No em-dash in anything written here: a comma, a colon, a full stop or parentheses ' +
      'instead. The ones in the baseline are the character itself (a test input, a regex, ' +
      'an OCR sample, a stored separator) and the legal documents.',
    ratchet: true,
    find: () =>
      matches((path) => TEXT.test(path) && path !== 'scripts/conventions-baseline.json', new RegExp(EM_DASH, 'g'), {
        stripComments: false,
      }),
  },
  {
    id: 'button-as-link',
    why:
      'A <button> is not styled as a link: use `Button` (components/Button.tsx), `quiet` ' +
      'for a dense row. The baseline is the backlog `Button` exists to work through.',
    ratchet: true,
    find: () => matches(webSource, inTag('button', 'className="link["\\s]')),
  },
  {
    id: 'title-on-control',
    why:
      'A control\'s tooltip is `data-tip` (or `Button`\'s `tip`), not `title`: the native ' +
      'one waits over a second every time. `title` is for text an ellipsis may cut short.',
    ratchet: true,
    find: () => matches(webSource, inTag('button|Button', 'title=')),
  },
  {
    id: 'bare-primary-class',
    why: 'A filled button is `<Button variant="primary">`, not the old bare `.primary` class.',
    only: [],
    find: () => matches(webSource, /className="primary["\s]/g),
  },
  {
    id: 'icon-library-seam',
    why:
      'Icons are imported from components/icons.tsx, never from lucide-react directly: ' +
      'that file sizes each one against what it sits beside and is the one place to ' +
      'change the library.',
    only: ['apps/web/src/components/icons.tsx'],
    find: () => matches(webSource, /from\s+['"]lucide-react['"]/g),
  },
  {
    id: 'raw-fetch',
    why:
      'The page calls the API through `request()` in notes-api.ts, which is where a ' +
      'failed fetch becomes an `OfflineError` and a check of the connection. The files ' +
      'allowed a `fetch` of their own each say why in a comment beside it.',
    only: [
      'apps/web/src/notes-api.ts',
      // The check itself.
      'apps/web/src/connectivity.ts',
      // Runs inside the import Web Worker, where the page's connectivity store is not.
      'apps/web/src/attachment-text.ts',
      // Better Auth's device endpoints, which the service worker never touches.
      'apps/web/src/device-api.ts',
      // Reporting an error must not itself go through the code that failed.
      'apps/web/src/report-error.ts',
    ],
    find: () =>
      matches((path) => webSource(path) && !path.startsWith('apps/web/src/sw/'), /(?<![\w.$])fetch\(/g),
  },
  {
    id: 'server-write-follows-offline',
    why:
      'A component that writes to the server directly (`api.deleteTag(…)` and the like, ' +
      'the management calls that need a connection) reads `useOffline()` and fades or ' +
      'disables the control without one, rather than letting the press fail. One hit ' +
      'per file. Nine of nine trial implementations of a new settings action missed ' +
      'this with the rule written in prose, because the page beside it did too.',
    ratchet: true,
    find: () => {
      const found = [];
      for (const path of tracked) {
        if (!webSource(path) || !/^apps\/web\/src\/(components|routes)\//.test(path)) continue;
        const text = code(path);
        const write = /(?<![\w.$])api\.(?:delete|merge|rename|create|update|remove|empty|purge|set|add)[A-Za-z]*\(/.exec(text);
        if (write && !/\buseOffline\b|\boffline\b/.test(text)) found.push({ path, line: lineOf(text, write.index) });
      }
      return found;
    },
  },
  {
    id: 'navigator-online',
    why:
      '`navigator.onLine` is a hint that starts a check, never an answer: read ' +
      '`connectivity.ts` instead. While it was a veto a laptop sat offline for a day ' +
      'with every request succeeding.',
    only: ['apps/web/src/connectivity.ts', 'apps/web/src/auth-client.ts', 'apps/web/src/offline-file.ts'],
    find: () => matches(webSource, /navigator\.onLine\b/g),
  },
  {
    id: 'blob-delete',
    why:
      'Nothing but the sweep deletes a stored file, and only one the store has ' +
      'tombstoned (`deleted_blobs`), so a store wound back finds its files. The two ' +
      'callers allowed take back an upload that was refused before any row named it.',
    only: ['apps/api/src/lib/store-attachment.ts', 'apps/api/src/routes/attachments.ts', 'apps/api/src/lib/sweep.ts'],
    perFile: 1,
    find: () => matches(apiSource, /\bBLOBS\.delete\(/g),
  },
  {
    id: 'no-analyze',
    why:
      'No `PRAGMA optimize` and no `ANALYZE`, on D1 or inside an object: the statistics ' +
      'they write made the queries this codebase pins two to three times worse.',
    only: [],
    find: () => matches(apiSource, /PRAGMA\s+optimize|\bANALYZE\b(?!\s*:)/gi),
  },
];

/*
 * A store's schema files are applied once per object and never again, so an edit to one
 * that has shipped reaches no existing account and makes a new account's store differ
 * from every old one. A change is a new file appended to `SCHEMA`. The hashes are of the
 * files as they shipped; a new file is added here in the commit that adds it.
 */
const SCHEMA_DIR = 'apps/api/src/store/schema/';
const SHIPPED_SCHEMA = {
  // Filled by `--update` for files not yet listed; an existing entry is never rewritten.
};

/** Play refuses a "What's new" over 500 characters, and CI would find out at upload. */
const WHATS_NEW = 'apps/android/store/whatsnew/whatsnew-en-US';

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
const failures = [];
const notes = [];
const next = { schema: { ...SHIPPED_SCHEMA, ...(baseline.schema ?? {}) } };

for (const rule of RULES) {
  const found = rule.find();
  const byFile = new Map();
  for (const hit of found) byFile.set(hit.path, [...(byFile.get(hit.path) ?? []), hit.line]);

  if (rule.ratchet) {
    const allowed = baseline[rule.id] ?? {};
    next[rule.id] = Object.fromEntries([...byFile].map(([path, lines]) => [path, lines.length]).sort());
    for (const [path, lines] of byFile) {
      const had = allowed[path] ?? 0;
      if (lines.length > had) {
        failures.push(
          `${rule.id}: ${path} has ${lines.length} (lines ${lines.join(', ')}), the baseline allows ${had}.\n    ${rule.why}`,
        );
      } else if (lines.length < had) {
        notes.push(`${rule.id}: ${path} is down to ${lines.length} from ${had}.`);
      }
    }
    for (const path of Object.keys(allowed)) {
      if (!byFile.has(path)) notes.push(`${rule.id}: ${path} is down to 0 from ${allowed[path]}.`);
    }
    continue;
  }

  for (const [path, lines] of byFile) {
    const over = rule.perFile !== undefined && lines.length > rule.perFile;
    if (rule.only.includes(path) && !over) continue;
    failures.push(`${rule.id}: ${path}:${lines.join(', ')}\n    ${rule.why}`);
  }
}

const sha = (path) => createHash('sha256').update(read(path)).digest('hex').slice(0, 16);
for (const path of tracked) {
  if (!path.startsWith(SCHEMA_DIR) || !/\/\d{4}-[^/]+\.ts$/.test(path)) continue;
  const name = path.slice(SCHEMA_DIR.length);
  const shipped = next.schema[name];
  if (shipped === undefined) {
    if (update) next.schema[name] = sha(path);
    else failures.push(`schema: ${path} is new and not recorded. Run \`pnpm check:conventions --update\` in the commit that adds it.`);
  } else if (shipped !== sha(path)) {
    failures.push(
      `schema: ${path} was edited after it shipped.\n    Schema files are append-only: they are applied once per object, so a change is a new 00NN file appended to SCHEMA, never an edit.`,
    );
  }
}
for (const name of Object.keys(next.schema)) {
  if (!tracked.includes(SCHEMA_DIR + name)) failures.push(`schema: ${SCHEMA_DIR}${name} was removed. Shipped schema files stay.`);
}

/*
 * AGENTS.md is read whole into every agent session, so each byte in it is paid for on
 * every turn of every one. It reached 91 KB a paragraph at a time, each added after a
 * correction and none ever weighed against the rest, and a trial then scored the same
 * with 4 KB of it (2026-12-15). The cap is what makes adding to it a decision: a rule
 * that would pass it has to displace one, or go where rules cost nothing until needed.
 * Raising the number is allowed, in a commit that says what the new text earned.
 */
const AGENTS = 'AGENTS.md';
const AGENTS_MAX_BYTES = 8 * 1024;
if (tracked.includes(AGENTS)) {
  const bytes = Buffer.byteLength(read(AGENTS));
  if (bytes > AGENTS_MAX_BYTES) {
    failures.push(
      `agents-size: ${AGENTS} is ${bytes} bytes; the cap is ${AGENTS_MAX_BYTES}.\n` +
        '    It is read into every session whole. A new rule goes, in this order: into this script, if a\n' +
        '    machine can hold it; into a comment beside the code or docs/contributing/, if it explains why\n' +
        '    something is built as it is; into AGENTS.md only if it is a judgment call or names something\n' +
        '    that is the user\'s and not an agent\'s, and then something else there makes room for it.',
    );
  }
}

if (tracked.includes(WHATS_NEW)) {
  const length = [...read(WHATS_NEW).trim()].length;
  if (length > 500) failures.push(`whatsnew: ${WHATS_NEW} is ${length} characters; Play takes 500.`);
}

/*
 * The Worker answers an unknown path with index.html, so a deleted worker script is a
 * 200 the browser cannot install and the old worker stays in charge on every device for
 * good. Retiring the worker means shipping one that unregisters itself.
 */
if (!tracked.includes('apps/web/src/sw/sw.ts')) {
  failures.push('service-worker: apps/web/src/sw/sw.ts is gone. Never delete the worker; ship one that unregisters itself.');
}

if (update) {
  writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
  console.log(`Wrote ${BASELINE.slice(ROOT.length + 1)}. Say in the commit what changed and why.`);
  process.exit(0);
}

for (const note of notes) console.log(`note: ${note} Lower it with --update.`);
if (failures.length) {
  console.error(`\n${failures.length} convention${failures.length === 1 ? '' : 's'} broken:\n`);
  for (const failure of failures) console.error(`  ${failure}\n`);
  process.exit(1);
}
console.log(`Conventions hold (${RULES.length + 4} rules).`);
