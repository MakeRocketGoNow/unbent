import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { accountPlanFor } from '../lib/account-plan.js';
import { accountPlanOf, planFor, planRow, updatePlan } from '../lib/plan.js';
import { billingOn } from '../lib/stripe.js';
import { requireAuth } from '../lib/session.js';
import { withRepos } from '../lib/repos-middleware.js';
import { deleteKeys, orphanKeys } from '../lib/blobs.js';
import type { AttachmentsRepo } from '../lib/attachments-repo.js';
import { OperatorCursorError, directoryRow, dropDirectoryRow, listOperatorAccounts, operatorAccountRow } from '../lib/directory.js';
import { dropRestore, listRestores, settleRestore, startRestore, undoneRow } from '../lib/restores.js';
import { beginDump } from '../lib/dump.js';
import { MIRROR_STATUS_KEY, STATUS_KEY, dumpPrefix } from '../lib/backups.js';
import { beforeLoadKey, describeDump, dumpBeforeLoad, loadReserve, resolveDumpDownload, resolveDumpKey, streamDump } from '../lib/load.js';
import { isOperator } from '../lib/instance.js';
import { listFeedback, markFeedbackRead, parseFeedbackCursor } from '../lib/assistant-feedback.js';
import { userPrefix } from '../lib/repo.js';
import { clearAccount, deleteAccount } from '../lib/account-deletion.js';
import { accountDeletionOffered } from '../auth.js';
import { storeFor } from '../lib/store-client.js';
import { sweepStores } from '../lib/sweep.js';
import { SWEEP_TOKEN_HEADER, sweepTokenMatches } from '../lib/sweep-token.js';
import { BOOKMARK_PATTERN, RESTORE_WINDOW_MS, isRestoreUnsupported, readRestoreAbort, readRestoreRefusal } from '../store/restore.js';
import type { StoreStats } from '../store/user-store.js';
import type { AccountDumps, BackupsStatus, DumpStatus, MirrorStatus, OperatorSort, OperatorSortDir } from '@unbent/shared';
import { OPERATOR_PAGE_MAX, OPERATOR_PAGE_SIZE, OPERATOR_SEARCH_MAX, OPERATOR_SORTS, OPERATOR_SORT_FIRST } from '@unbent/shared';
import type { AppEnv } from '../types.js';

/**
 * The deploy job's way into the sweep. Passes a request without the header on to the
 * session checks; answers one with it, either by sweeping or with the same 404 a
 * non-operator gets.
 */
const sweepByToken = createMiddleware<AppEnv>(async (c, next) => {
  const presented = c.req.header(SWEEP_TOKEN_HEADER);
  if (presented === undefined) return next();
  if (!(await sweepTokenMatches(c.env, presented))) return c.json({ error: 'Not found' }, 404);
  console.log('[store] token sweep');
  return c.json(await sweepStores(c.env, { restart: c.req.query('restart') === '1' }));
});

const testPlanBody = z.object({
  plan: z.enum(['trial', 'active', 'inactive']),
  until: z.number().int().nullable(),
  /** A Stripe customer id to put on the row, so the suite can send the webhook an event that finds it. */
  customerId: z.string().max(64).optional(),
});

/** The comp: `comp` with an end (epoch ms, or null for none) and the storage in GB, or `end`. */
const compBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('comp'), until: z.number().int().nullable(), storageGb: z.number().int().min(1).max(10_000).optional() }),
  z.object({ action: z.literal('end') }),
]);

/**
 * Destructive maintenance, all scoped to the caller's own data.
 *
 * Every route here enumerates or deletes under `users/{me}/` and reads the session user's
 * own note store, so none of them can see or touch another account. An operator-wide sweep would
 * need separate, deliberately privileged handling.
 */
export const admin = new Hono<AppEnv>()
  /**
   * Deletes R2 objects with no attachment row pointing at them.
   *
   * R2 has no foreign keys, so objects outlive their metadata when a crash lands between
   * BLOBS.put and the metadata insert, or when a user row cascades away its attachment
   * rows without its prefix having been swept: account deletion sweeps first, so what is
   * left here is a row removed by hand or by a test fixture. Neither is reachable through
   * the app, so only a sweep reclaims the storage.
   *
   * Dry run by default; `?apply=1` deletes.
   *
   * An upload in flight is not an orphan. The object is written first and the row after,
   * so a sweep that subtracted the keys it had already listed from the bucket would
   * delete a file an import or a share had just stored, leaving the note pointing at
   * nothing. Young objects are skipped (`orphanKeys`), and on apply the keys are listed
   * again immediately before delete, so a row that landed during the first walk is kept.
   */
  .post('/admin/gc-blobs', requireAuth, withRepos, async (c) => {
    // A preview with stores of its own still shares the dev instance's bucket, where this
    // account's files are referenced by dev's store and not by this one. Every one of them
    // would read as an orphan here, and `?apply=1` would delete the lot from dev.
    if (c.env.PREVIEW_OWN_STORES === '1') {
      return c.json({ error: 'Not on a preview with stores of its own: the files belong to the dev instance.' }, 409);
    }
    const userId = c.get('userId')!;
    const apply = c.req.query('apply') === '1';
    const prefix = userPrefix(userId);
    const attachments = c.get('attachments');

    const { referenced, awaitingDeletion } = await referencedBlobKeys(attachments);

    let orphans: string[] = [];
    let stored = 0;
    let cursor: string | undefined;

    // Paginate: a large account holds far more objects than one list() returns.
    // Orphans are collected a page at a time rather than buffering every object
    // first: an archive is thousands of files, and the sweep only needs the ones
    // no row names. Age is decided per object (`orphanKeys`), so a page is enough.
    for (;;) {
      const page = await c.env.BLOBS.list({ prefix, cursor, limit: 1000 });
      stored += page.objects.length;
      orphans.push(...orphanKeys(page.objects, referenced));
      if (!page.truncated) break;
      cursor = page.cursor;
    }

    if (apply) {
      // A file recorded while the bucket was being listed is in the store now and was
      // not in `referenced` above. Read again, and only then delete: the first snapshot
      // is what named the leftovers, not what is safe to take.
      const still = await referencedBlobKeys(attachments);
      orphans = orphans.filter((key) => !still.referenced.has(key));
      await deleteKeys(c.env.BLOBS, orphans);
    }

    return c.json({
      referenced: referenced.size,
      awaitingDeletion,
      stored,
      orphaned: orphans.length,
      deleted: apply ? orphans.length : 0,
      dryRun: !apply,
      keys: orphans.slice(0, 50),
    });
  })

  /**
   * Permanently deletes notes and their attachments.
   *
   * `?scope=trashed` (default) empties the trash, the storage that soft delete leaves
   * behind. `?scope=all` wipes every note in the account, which is what makes a trial
   * import repeatable. Each call takes a page and answers with `remaining`.
   *
   * Irreversible, so it requires `?confirm=DELETE` rather than firing on a bare POST: a
   * mistyped URL or a stray retry should not be able to empty an account.
   */
  .post('/admin/purge-notes', requireAuth, withRepos, async (c) => {
    const scope = c.req.query('scope') === 'all' ? 'all' : 'trashed';

    if (c.req.query('confirm') !== 'DELETE') {
      return c.json(
        {
          error: 'Confirmation required',
          hint: `Repeat this request with &confirm=DELETE to permanently delete ${
            scope === 'all' ? 'every note in this account' : 'all trashed notes'
          }.`,
        },
        400,
      );
    }

    // A page of the scope per call, and how much is left; the client calls until that
    // is zero. See `NotesRepo.purge` for why one call cannot do it all. The files are
    // not deleted here: the store tombstoned their keys with the rows, and the hourly
    // sweep deletes the objects thirty-five days on (`DeletedBlobs`), so this account
    // can still be wound back to before the purge with its files.
    const { notes, keys, remaining } = await c.get('notes').purge(scope);

    return c.json({ scope, notesDeleted: notes, filesDeleted: keys.length, remaining });
  })

  /**
   * Counts the notes in every notebook and tag again, and the account's totals, and
   * corrects any stored count that disagrees. Answers with how many did.
   *
   * Not destructive, unlike its neighbours: the counts are derived, so the worst a recount
   * can do is replace a wrong number with the right one. It lives here because it is the
   * same kind of operation: over the whole account, run by hand from Maintenance.
   */
  .post('/admin/recount-notes', requireAuth, withRepos, async (c) => {
    return c.json({ corrected: await c.get('notes').recountNotes() });
  })

  /**
   * Removes the accounts the test suites create, with their note stores.
   *
   * The live suites sign up throwaway `@example.test` actors, and `pnpm test` purges them
   * afterwards. That used to be one SQL statement against local D1 (delete the user rows
   * and let the cascade take the notes), but the notes are in objects now, and nothing but
   * the Worker can reach one. So the purge is a route: clear each actor's files and store
   * as a deletion does (`clearAccount`), then delete the user row, whose cascade takes the
   * sessions, and drop the directory row. The row goes at once, without the wait the sweep
   * gives a deleted account for late writes (`LATE_WRITES_MS`): the purge runs after the
   * suites, when nothing is left to write as these actors. Their files have to go here,
   * though, since the row is the last thing that names the prefix: the suites upload,
   * and before this swept R2 every run left its files in the local bucket for good.
   *
   * Local only, in the one way this codebase already draws that line: `ALLOW_TEST_CREDENTIALS`
   * is passed by `pnpm dev` on the command line and cannot be copied into a deployed
   * Worker, and the route answers 404 without it. No session, because the suites' actors
   * are the ones being deleted; the address pattern is the whole scope, and no real account
   * has one.
   */
  .post('/admin/test/purge-fixtures', async (c) => {
    if (c.env.ALLOW_TEST_CREDENTIALS !== '1') return c.json({ error: 'Not found' }, 404);
    const { results } = await c.env.DB.prepare(`SELECT id FROM user WHERE email LIKE '%@example.test'`).all<{ id: string }>();
    let wiped = 0;
    const failed: string[] = [];
    for (const { id } of results) {
      try {
        await clearAccount(c.env, id);
        wiped += 1;
      } catch (err) {
        // The actor is kept, rows and all, for the next purge to try again: `clearAccount`
        // has said which half failed, and a row dropped now would leave its files with
        // nothing to find them.
        console.error(`purge-fixtures: clear failed for ${id}:`, err);
        failed.push(id);
        continue;
      }
      await c.env.DB.prepare(`DELETE FROM user WHERE id = ?1`).bind(id).run();
      await dropDirectoryRow(c.env.DB, id);
    }
    return c.json({ users: results.length, wiped, failed });
  })

  /**
   * The live suite's way of ending its own actor's plan (`test/plan.test.ts`), where
   * `purge-fixtures` is its way of removing the actor: local only, by the same switch,
   * and self-scoped: a session may move only its own row. The body is the row's `plan`
   * and an end `until` in epoch milliseconds, or null for none. The operator's comp is
   * the real control (`POST /admin/accounts/:id/plan`); this exists so the suite can
   * reach `inactive` without waiting a fortnight.
   */
  .post('/admin/test/plan', requireAuth, async (c) => {
    if (c.env.ALLOW_TEST_CREDENTIALS !== '1') return c.json({ error: 'Not found' }, 404);
    const parsed = testPlanBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'plan and until, please' }, 400);
    const userId = c.get('userId')!;
    await planFor(c.env.DB, userId);
    await updatePlan(c.env.DB, userId, {
      plan: parsed.data.plan,
      planUntil: parsed.data.until,
      // A customer id starts a new Stripe story for the row: what an earlier case's events
      // left on it (the subscription, its status, the stamp the guard orders by) would
      // otherwise refuse the next case's first event as older.
      ...(parsed.data.customerId !== undefined
        ? { customerId: parsed.data.customerId, subscriptionId: null, subscriptionStatus: null, cancelsAt: null, eventAt: null, source: null }
        : {}),
    });
    return c.json({ ok: true });
  })

  /*
     The operator's window into a note store. An object has no console: nothing lists its
     tables, nothing runs a query against it, nothing copies it out. These routes are that
     console, and they are what `wrangler d1 execute`, `d1 export` and Time Travel used to
     be for the shared database.

     `stats` and `dump` are the signed-in user's own by default; a session in
     OPERATOR_EMAILS may name another account with `?user=`, and every such read is logged
     with both ids, since it is one person reading another's notes and the log is the
     record of it. `sql`, `restore` and `sweep` are the operator's alone: a raw query over
     someone's notes, winding them back, and the walk over every account, which a deploy
     job may also start, with the deployment's sweep token instead of a session.
  */

  /** Row counts, size and schema version of one store. */
  .get('/admin/store/stats', requireAuth, async (c) => {
    const target = await operatorTarget(c);
    if (target instanceof Response) return target;
    return c.json(await storeFor(c.env, target).stats());
  })

  /**
   * Gives one store's change feed a new epoch, so every device holding a cursor into it
   * starts over from a snapshot. The restore route does this itself once a restore is
   * applied; this is the hand-run version for when that step failed (the answer says
   * so), or for any other reason to make every device of an account resync.
   */
  .post('/admin/store/feed-epoch', requireAuth, async (c) => {
    const target = await operatorTarget(c);
    if (target instanceof Response) return target;
    console.log(`[store] operator=${c.get('user')?.email} feed-epoch user=${target}`);
    return c.json({ user: target, ...(await storeFor(c.env, target).feedRestored()) });
  })

  /**
   * One SELECT against one store, rolled back whatever it does; see `readOnlySql`. For
   * `EXPLAIN QUERY PLAN` on a slow account as much as for looking at rows.
   */
  .post(
    '/admin/store/sql',
    requireAuth,
    zValidator('json', z.object({ query: z.string().min(1), binds: z.array(z.union([z.string(), z.number(), z.null()])).default([]), user: z.string().optional() })),
    async (c) => {
      const email = c.get('user')?.email;
      if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
      const { query, binds, user } = c.req.valid('json');
      const target = user ?? c.get('userId')!;
      // The same check `operatorTarget` makes: a store is created for any name it is
      // asked for, so an id nothing knows must be refused before it is one.
      if (target !== c.get('userId') && !(await directoryRow(c.env.DB, target))) {
        return c.json({ error: 'No such account' }, 404);
      }
      console.log(`[store] operator=${email} sql user=${target}`);
      try {
        return c.json(await storeFor(c.env, target).readOnlySql(query, binds));
      } catch (err) {
        // The query's own error (a misspelt column, a refused statement) is the answer.
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    },
  )

  /**
   * Winds one account's store back to a moment in the last thirty days: the rollback for a
   * bad migration or a bad edit. `{ user, at }` with `at` in milliseconds or ISO 8601, or
   * `{ user, bookmark }` to restore to a bookmark this route handed out, which is how a
   * restore is undone. `user` defaults to the caller, as on `sql`.
   *
   * A dry run unless the body says `confirm: "RESTORE"`: the dry run resolves the time to
   * a bookmark, which is where a time outside the window is refused, and shows the store
   * as it is now. Dump the store before the real thing (`GET …/dump?user=`): the undo
   * bookmark covers a restore to the wrong time for thirty days, and the dump covers it
   * after that, outside the platform.
   *
   * The object restarts to apply the restore, so the call into it fails by design and the
   * reason it fails with carries the undo bookmark (see `UserStore.restoreTo`). The route
   * then reads the restored store's stats through a fresh stub, since the old one is
   * broken by the restart, and answers with both. If that read fails, the restore still
   * happened; `stats` again shows the result.
   *
   * Logged with both ids before the call, and with the undo bookmark by the object, so
   * the record exists however the request ends.
   */
  .post(
    '/admin/store/restore',
    requireAuth,
    zValidator(
      'json',
      z
        .object({
          user: z.string().optional(),
          at: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
          bookmark: z.string().regex(BOOKMARK_PATTERN).optional(),
          confirm: z.literal('RESTORE').optional(),
          // The newest history row the caller saw; see `startRestore`.
          ifNewest: z.number().int().nonnegative().optional(),
        })
        .refine((b) => (b.at === undefined) !== (b.bookmark === undefined), { message: 'Give exactly one of `at` or `bookmark`.' }),
    ),
    async (c) => {
      const email = c.get('user')?.email;
      if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
      const { user, at, bookmark, confirm, ifNewest } = c.req.valid('json');
      const target = user ?? c.get('userId')!;
      if (target !== c.get('userId')) {
        const row = await directoryRow(c.env.DB, target);
        if (!row) return c.json({ error: 'No such account' }, 404);
        // A deleted account's store was wiped, and the wipe is history like anything
        // else: a restore would bring its notes back, and they would sit there until the
        // sweep wiped them again. The directory's tombstone is the one thing that decides
        // an account is gone (see lib/sweep.ts), so it decides this too.
        if (row.deletedAt !== null) return c.json({ error: 'That account was deleted; its store is not restored.' }, 409);
      }

      let to: { at: number } | { bookmark: string };
      if (bookmark !== undefined) {
        to = { bookmark };
      } else {
        const ms = typeof at === 'number' ? at : Date.parse(at!);
        if (Number.isNaN(ms)) return c.json({ error: '`at` is neither milliseconds nor an ISO 8601 time.' }, 400);
        if (ms > Date.now()) return c.json({ error: '`at` is in the future.' }, 400);
        if (ms < Date.now() - RESTORE_WINDOW_MS) return c.json({ error: '`at` is more than thirty days ago; the store keeps no history that far back.' }, 400);
        to = { at: ms };
      }

      const store = storeFor(c.env, target);
      if (confirm !== 'RESTORE') {
        try {
          const preview = await store.restorePreview(to);
          return c.json({
            dryRun: true,
            user: target,
            ...preview,
            hint: `Dump the store first (GET /api/admin/store/dump?user=${target}), then repeat this request with "confirm": "RESTORE".`,
          });
        } catch (err) {
          const refused = readRestoreRefusal(err);
          if (refused !== null) return restoreRefused(c, refused);
          // A dry run schedules nothing, so whatever this was, nothing changed. Not
          // necessarily the connection: the object can fail on wake too, a pending
          // migration say, and the log line below is where that error is.
          console.error(`[store] restore preview failed for user=${target}:`, err);
          return c.json({ error: 'The dry run failed; nothing was scheduled. The Worker log has the error.' }, 502);
        }
      }

      console.log(`[store] operator=${email} restore user=${target} to=${'at' in to ? new Date(to.at).toISOString() : to.bookmark}`);
      // The history's row is started before the restore is scheduled, as the load route
      // starts its own before `loadBegin`, and settled once the store answers. Started
      // after, every way out below that is not a clean answer (an outcome unknown, a
      // restore that will apply on the next restart, a failed write) would leave an
      // older row as the newest and the page offering its undo, a press that throws this
      // restore away under a confirm that says nothing of it (`lib/restores.ts`). A
      // restore to a bookmark that a recorded row handed out is that row's undo, and says
      // so (`undoes`), which is how the page knows not to offer it again.
      //
      // The one write here that is not best-effort. Without its row the older one stays
      // the newest, and the page offers that undo beneath this restore, so a start that
      // fails refuses the restore; nothing has touched the store yet, so refusing costs
      // a retry. 0038 carried on past a failed clear, and its next write overwrote the
      // record anyway; a list has no next write that hides the older row (found in review).
      let recordId: number | null;
      try {
        recordId = await startRestore(c.env.DB, {
          userId: target,
          operatorId: c.get('userId')!,
          kind: 'at' in to ? 'moment' : 'bookmark',
          toAt: 'at' in to ? to.at : undefined,
          undoes: 'bookmark' in to ? await undoneRow(c.env.DB, target, to.bookmark) : null,
          ifNewest,
        });
      } catch (err) {
        console.error(`[store] starting the history's row before a restore failed for user=${target}; nothing was restored:`, err);
        return c.json({ error: 'The restore history could not be written, so nothing was restored. The Worker log has the error; try again.' }, 503);
      }
      if (recordId === null) {
        return c.json({ error: 'Something else was restored or loaded since the history was read, so nothing was restored. The history now lists it; undo from its newest row.' }, 409);
      }
      let undo: string | null;
      try {
        await store.restoreTo(to);
        // `restoreTo` aborts the object and so never returns; getting here means it did not,
        // which leaves the restore scheduled to fire by itself on the next restart, the
        // delayed hazard `restoreTo` exists to avoid. Said loudly, in the log and the answer.
        console.error(`[store] restore for user=${target} returned instead of restarting; it will apply on the store's next restart`);
        return c.json(
          {
            error:
              'The store did not restart, so the restore is scheduled but not yet applied. It will apply by itself the next time the store restarts; call this again to apply it now.',
          },
          500,
        );
      } catch (err) {
        const abort = readRestoreAbort(err);
        const refused = abort.scheduled ? null : readRestoreRefusal(err);
        if (refused !== null) {
          await recording(`dropping the history's row of a refused restore for user=${target}`, () => dropRestore(c.env.DB, recordId));
          return restoreRefused(c, refused);
        }
        if (!abort.scheduled) {
          // Neither the abort nor a refusal: a dropped connection, an internal error, an
          // abort whose reason the runtime replaced. The restore may have been scheduled,
          // or applied, so this must not read as "nothing happened".
          console.error(`[store] restore outcome unknown for user=${target}:`, err);
          return c.json(
            {
              error:
                'The restore may have been applied. Check for a "[store] restore scheduled" line in the Worker log, and GET /api/admin/store/stats, before trying again.',
            },
            502,
          );
        }
        undo = abort.undo;
      }

      // The restore wound the feed's counter back with everything else; a new epoch
      // tells every device holding a cursor from the old history to start over, which
      // is the only safe thing a device under a rewound counter can do. Named before the
      // stats so the answer below can say whether it happened.
      let feedEpoch: string | null = null;
      try {
        feedEpoch = (await storeFor(c.env, target).feedRestored()).epoch;
      } catch (err) {
        console.error(`[store] feedRestored after restore failed for user=${target}:`, err);
      }
      let stats: StoreStats | null = null;
      try {
        stats = await storeFor(c.env, target).stats();
      } catch (err) {
        console.error(`[store] stats after restore failed for user=${target}:`, err);
      }
      // The way back, kept where a reload of the operator page finds it (MAK-189, MAK-198).
      // The answer and the log carry the bookmark too, so a failure here is logged and
      // not answered; `recorded` tells the page whether the history has it, and so
      // whether to keep the answer's own undo on offer.
      const recorded =
        (await recording(`settling the history's row after a restore for user=${target}`, async () => {
          await settleRestore(c.env.DB, recordId, { state: 'applied', undo });
          return true;
        })) === true;
      return c.json({
        restored: true,
        user: target,
        undo,
        recorded,
        // The history row's id, for the page's fallback undo to send as `ifNewest`.
        record: recordId,
        feedEpoch,
        stats,
        note: [
          'The store restarted to apply the restore, so the request inside it failed by design.',
          undo
            ? 'To undo, restore to the `undo` bookmark.'
            : 'The undo bookmark did not survive the restart; the Worker log has it on the "[store] restore scheduled" line.',
          stats ? null : 'Reading the restored store failed; call GET /api/admin/store/stats again.',
          feedEpoch ? null : 'The feed was not given a new epoch; devices with a cursor may miss what is written next. Call POST /api/admin/store/feed-epoch for this account.',
        ]
          .filter(Boolean)
          .join(' '),
      });
    },
  )

  /**
   * Replaces one account's store with a dump from the backups bucket (MAK-171, part 4):
   * the way back from a fault noticed after the thirty days of history, and the last
   * step of the runbook for losing the whole Cloudflare account. `{ user, dump }`, where
   * `dump` is a date (that day's daily dump) or a key under the account's own
   * `stores/<user>/` prefix (`resolveDumpKey`), so a dump can only be loaded into the
   * account it was taken from. Operator only; a deleted account is refused as the
   * restore route refuses it; an instance with no backups bucket bound has no dumps to
   * load.
   *
   * A dry run unless the body says `confirm: "LOAD"`. The dry run reads the dump's head
   * and tail (whose it is, when it was taken, whether its rows are one moment of the
   * store) and shows the store as it is now. The real thing, in order:
   *
   * 1. Dump the store as it stands to `stores/<user>/<time>-before-load.sql`
   *    (`beforeLoadKey`), the same file the daily run writes, which the nightly mirror
   *    then copies off-account. It is the way back once the thirty days are up, and the
   *    only way back where the runtime keeps no history. A failure here changes nothing.
   * 2. `loadBegin`: the object takes its bookmark (the `undo` in the answer, which the
   *    restore route winds back to in one call), empties itself and marks itself
   *    loading. From here on the store refuses every request but these until step 4.
   *    The restore history's row for the load is started just before (see there).
   * 3. Stream the file into the object in pages (`streamDump`).
   * 4. `loadFinish`: the object checks the dump is this account's and from a schema this
   *    code knows, applies any schema file the dump lacked, names a new feed epoch so
   *    every device starts over from a snapshot, and only then clears the mark.
   *
   * A failure after step 2 leaves the store loading, and the answer says so, with both
   * ways out: restore to `undo`, or load `before`, or call this again, which starts
   * over. Either of the last two is this route on a store that is already loading, so
   * step 1 is skipped then (a dump of a half-loaded store is not a way back, and
   * `dumpBegin` refuses it anyway) and the object keeps the `undo` and `before` of the
   * first attempt (found in review: the first version dumped first every time, and so
   * could never be called again). The dump object is opened after step 1 and before
   * step 2, so an R2 refusal is a load that never started rather than one that emptied
   * the store, and the open stream does not sit idle through an archive's dump. Logged
   * with both ids before anything is read.
   */
  .post(
    '/admin/store/load',
    requireAuth,
    zValidator('json', z.object({ user: z.string().optional(), dump: z.string().min(1), confirm: z.literal('LOAD').optional() })),
    async (c) => {
      const email = c.get('user')?.email;
      if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
      const bucket = c.env.BACKUPS;
      if (!bucket) return c.json({ error: 'This instance has no backups bucket bound, so there are no dumps to load.' }, 501);
      const { user, dump, confirm } = c.req.valid('json');
      const target = user ?? c.get('userId')!;
      if (target !== c.get('userId')) {
        const row = await directoryRow(c.env.DB, target);
        if (!row) return c.json({ error: 'No such account' }, 404);
        // As the restore route reasons: the owner asked for the notes to go, and a load
        // would bring them back under an account the sweep is wiping.
        if (row.deletedAt !== null) return c.json({ error: 'That account was deleted; its store is not loaded.' }, 409);
      }
      const key = resolveDumpKey(target, dump);
      if (!key) return c.json({ error: '`dump` must be a date (YYYY-MM-DD) or a key under this account\'s stores/ prefix.' }, 400);
      // The dry run reads the account too, so the line comes before either.
      console.log(`[store] operator=${email} load${confirm === 'LOAD' ? '' : ' dry-run'} user=${target} key=${key}`);
      const described = await describeDump(bucket, key);
      if (!described) return c.json({ error: `No dump at ${key}.` }, 404);
      if (described.owner !== target) {
        return c.json({ error: `${key} is not a dump of this account: its first line names ${described.owner ?? 'no account'}.` }, 409);
      }

      const store = storeFor(c.env, target);
      const current = await store.stats();
      if (confirm !== 'LOAD') {
        return c.json({
          dryRun: true,
          user: target,
          dump: described,
          current,
          hint: current.loading
            ? `The store is loading ${current.loading.key} and refusing requests; repeat this request with "confirm": "LOAD" to start over with ${key}.`
            : `Repeat this request with "confirm": "LOAD" to replace the store with ${key}. The store as it is now is dumped first, and the answer names the file.`,
        });
      }

      let before: string | null = null;
      if (current.loading) {
        console.log(`[store] load for user=${target} starts over on a store already loading ${current.loading.key}; no dump taken first`);
      } else {
        before = beforeLoadKey(target, Date.now());
        try {
          await dumpBeforeLoad(store, bucket, target, before, loadReserve(described.size));
        } catch (err) {
          console.error(`[store] load for user=${target}: the dump before it failed; nothing changed:`, err);
          return c.json({ error: `Dumping the store as it stands failed, so nothing was loaded: ${err instanceof Error ? err.message : String(err)}` }, 502);
        }
      }

      const object = await bucket.get(key);
      if (!object) return c.json({ error: `${key} went away since the dry run; nothing was loaded.`, before }, 404);

      // The history's row is started before `loadBegin`, for the restore route's reason:
      // from the moment the store is emptied, every older row's bookmark is from before
      // this load, and undoing to one would throw the loaded dump away under a confirm
      // that says nothing of the kind. A begin that empties the store and then fails to
      // answer leaves this row `started` and the newest, so the page offers no undo from
      // beneath it (found in review, when the directory kept one record). A start that
      // fails refuses the load, as it refuses a restore; the dump written above stays, and
      // the answer names it. The writes after it are logged and not answered.
      const recordId = await recording(`starting the history's row before a load for user=${target}`, () =>
        startRestore(c.env.DB, { userId: target, operatorId: c.get('userId')!, kind: 'load', dump: key }),
      );
      if (recordId === null) {
        return c.json({ error: 'The restore history could not be written, so nothing was loaded. The Worker log has the error; try again.', before }, 503);
      }

      let begun: { loadId: string; undo: string | null; before: string | null };
      try {
        begun = await store.loadBegin({ key, before });
      } catch (err) {
        // The call may have emptied the store before it failed to answer. Not "nothing
        // changed": `stats` says whether the store is loading.
        console.error(`[store] loadBegin for user=${target} failed:`, err);
        return c.json(
          { error: 'Starting the load failed, and the store may already be emptied and marked loading. Check GET /api/admin/store/stats; if it says loading, restore to the pre-load dump or call this again.', before },
          502,
        );
      }
      before = begun.before;
      // Its way back, kept now rather than at the end, so a load that stops partway has it
      // in the history as well as in the store's own marker. Every settle after this one
      // carries it again (`settleRestore` keeps what a null does not replace), so a write
      // here that fails does not leave a finished row with no undo while the answer says
      // the history has it (found in review).
      const way = { undo: begun.undo, before: begun.before };
      await recording(`noting the load's bookmark in the history for user=${target}`, () => settleRestore(c.env.DB, recordId, { state: 'started', ...way }));

      let result;
      try {
        result = await streamDump(store, object.body, begun.loadId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await recording(`marking the load failed in the history for user=${target}`, () => settleRestore(c.env.DB, recordId, { state: 'failed', ...way }));
        console.error(`[store] load for user=${target} from ${key} failed; the store is still marked loading:`, err);
        return c.json(
          {
            error: `The load failed: ${message}`,
            loading: true,
            user: target,
            undo: begun.undo,
            before,
            hint: [
              'The store is refusing every request until it is whole again.',
              begun.undo ? `POST /api/admin/store/restore with { "user", "bookmark": "${begun.undo}", "confirm": "RESTORE" } puts it back as it was.` : null,
              before ? `Or load ${before}, the dump taken before the store was emptied; or call this again to start over.` : 'Or call this again to start over.',
            ]
              .filter(Boolean)
              .join(' '),
          },
          502,
        );
      }

      const recorded =
        (await recording(`settling the history's row after a load for user=${target}`, async () => {
          await settleRestore(c.env.DB, recordId, { state: 'applied', ...way });
          return true;
        })) === true;
      return c.json({
        loaded: true,
        user: target,
        key,
        before,
        undo: begun.undo,
        recorded,
        // The history row's id, for the page's fallback undo to send as `ifNewest`.
        record: recordId,
        feedEpoch: result.feedEpoch,
        pages: result.pages,
        statements: result.statements,
        migrated: result.migrated,
        foreignKeyViolations: result.foreignKeyViolations,
        stats: result.stats,
        note: [
          `The store now holds ${key}; every device of the account will resync from a snapshot.`,
          begun.undo ? 'To undo, restore to the `undo` bookmark.' : before ? `To undo, load ${before}; this runtime keeps no bookmarks.` : 'There is nothing to undo to: this runtime keeps no bookmarks and no dump was taken first.',
          result.migrated.length ? `Schema files the dump lacked were applied: ${result.migrated.join(', ')}.` : null,
          result.foreignKeyViolations ? `${result.foreignKeyViolations} row(s) point at a parent the dump does not hold; the dump was read while the store was written to.` : null,
        ]
          .filter(Boolean)
          .join(' '),
      });
    },
  )

  /**
   * One store as SQL text: `sqlite3 account.db < dump.sql` rebuilds it, with nothing from
   * this repository needed. What `d1 export` was for the shared database, and how a
   * migration is rehearsed against a real account before it ships: dump, load, run the
   * new schema file's SQL against the copy. The file and its order are `lib/dump.ts`'s,
   * shared with the daily backup.
   *
   * Streamed a slice per pull, so an archive's worth of texts never sits in the Worker's
   * memory at once, not even for a client that reads slowly, which is what enqueuing
   * every slice from `start` would have allowed. Every slice is one store call, and an
   * invocation has fifty on Free: a 13k-note archive with 4k files and 2.4k texts (about
   * 31 MB of SQL) is about five.
   */
  .get('/admin/store/dump', requireAuth, async (c) => {
    const target = await operatorTarget(c);
    if (target instanceof Response) return target;
    // Asked for no mark, so the store always answers with its rows.
    const chunks = (await beginDump(storeFor(c.env, target), target)).chunks!;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      cancel() {
        void chunks.return(undefined);
      },
    });
    return new Response(body, {
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': `attachment; filename="unbent-store-${target}.sql"`,
        'Cache-Control': 'no-store',
      },
    });
  })

  /**
   * One batch of the walk, on demand: after a deploy that carries a schema file, so every
   * account is migrated within minutes rather than hours. The answer says whether the
   * pass is `done`; a caller sends `?restart=1` on the first call, so the pass starts at
   * the top rather than wherever the cron's cursor is, and calls again without it until
   * it is. See lib/sweep.ts.
   *
   * Two ways in. The deploy workflows send `SWEEP_TOKEN` in a header, since CI has no
   * session (scripts/sweep-stores.mjs); a person sends an operator session. A request
   * carrying the header is judged on the token alone and never falls through to the
   * session, so a wrong token is a 404 rather than a 401 that reads as "sign in".
   */
  .post('/admin/store/sweep', sweepByToken, requireAuth, async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    console.log(`[store] operator=${email} sweep`);
    return c.json(await sweepStores(c.env, { restart: c.req.query('restart') === '1' }));
  })

  /**
   * The backup's health, for the operator page (MAK-171, part 5): the two status files
   * the backup leaves in the backups bucket, read as they are. `status/dumps.json` is
   * what the daily run wrote last (`lib/backups.ts`), `status/mirror.json` what the
   * nightly mirror wrote (`scripts/mirror/write-status.mjs`); either is null until its
   * run has written one. An instance with no bucket bound answers `bound: false`, which
   * the page draws as "backups are not set up here" rather than as empty numbers.
   *
   * This is also how the page learns the session is an operator's: `/api/config` is
   * public and answers before there is a session, so it cannot say, and this route
   * answers a non-operator as the others do, as if it did not exist.
   * The emails of the accounts the dump status names as failing or stale are attached,
   * since the list beside the card pages and may not hold them.
   */
  .get('/admin/backups', requireAuth, async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    const bucket = c.env.BACKUPS;
    if (!bucket) return c.json({ bound: false } satisfies BackupsStatus);
    const [dumps, mirror] = await Promise.all([readStatus<DumpStatus>(bucket, STATUS_KEY), readStatus<MirrorStatus>(bucket, MIRROR_STATUS_KEY)]);
    // The status names accounts by id, and the card beside the list names them by
    // email. The list pages, so it may not hold the account in question; the emails
    // come with the status instead, one D1 read over the two bounded lists.
    // At most a hundred ids: each list is cut at fifty (`STATUS_LIST` in lib/backups.ts),
    // and a hundred is D1's cap on binds in one statement, so raising that number means
    // batching this query.
    const ids = [...new Set([...(dumps?.failing.map((f) => f.userId) ?? []), ...(dumps?.stale ?? [])])];
    const names: Record<string, string> = {};
    if (ids.length > 0) {
      // Other people's addresses, so logged like every other read of another account here.
      console.log(`[store] operator=${email} backups names=${ids.length}`);
      // The card's facts are the two status files, which matter most during an incident;
      // a D1 that is down for the moment costs the names, not the card.
      try {
        const { results } = await c.env.DB.prepare(`SELECT id, email FROM user WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(', ')})`)
          .bind(...ids)
          .all<{ id: string; email: string }>();
        for (const r of results) names[r.id] = r.email;
      } catch (err) {
        console.error(`[store] backups names lookup failed; the card shows ids:`, err);
      }
    }
    return c.json({ bound: true, dumps, mirror, names } satisfies BackupsStatus);
  })

  /**
   * A page of live accounts as the directory knows them, with the email from `user` and
   * the daily backup's record of each one's newest dump. One D1 query a page, by email
   * unless `sort` and `dir` name another order, with where the last page ended as the
   * cursor, narrowed to a search when `q` is given (`listOperatorAccounts`); the counts are the last sweep's, which is right for a view
   * across accounts (`lib/directory.ts`). Logged, as any read of other people's
   * accounts here is, with the search, since what was looked for is part of the read.
   */
  .get('/admin/accounts', requireAuth, async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    // `q` is cut to a length no address reaches, so a pasted page of text is not a pattern.
    const q = (c.req.query('q') ?? '').trim().slice(0, OPERATOR_SEARCH_MAX);
    console.log(`[store] operator=${email} accounts${q ? ` q=${JSON.stringify(q)}` : ''}`);
    // `after` is the previous page's `next`; `limit` is clamped, since a page is a D1
    // read and the client has no business asking for more than the list draws.
    const limit = Math.min(OPERATOR_PAGE_MAX, Math.max(1, Math.trunc(Number(c.req.query('limit'))) || OPERATOR_PAGE_SIZE));
    // An order the list does not know is the default rather than a 400, as a bad `limit`
    // is; a cursor it did not write is refused, since starting over would repeat a page.
    const sortParam = c.req.query('sort');
    const sort: OperatorSort = OPERATOR_SORTS.find((s) => s === sortParam) ?? 'email';
    const dir: OperatorSortDir = c.req.query('dir') === 'desc' ? 'desc' : c.req.query('dir') === 'asc' ? 'asc' : OPERATOR_SORT_FIRST[sort];
    try {
      return c.json(await listOperatorAccounts(c.env.DB, c.req.query('after') ?? '', limit, q, sort, dir));
    } catch (err) {
      if (err instanceof OperatorCursorError) return c.json({ error: err.message }, 400);
      throw err;
    }
  })

  /**
   * The assistants' feedback on the tools, newest first, with each account's address
   * (MAK-212, `lib/assistant-feedback.ts`): the unread rows, or with `?include=dismissed`
   * every row, a page at a time from `?after=`, the last page's `next`. Across accounts,
   * so logged as every read of other people's accounts here is.
   */
  .get('/admin/feedback', requireAuth, async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    const withDismissed = c.req.query('include') === 'dismissed';
    console.log(`[store] operator=${email} feedback${withDismissed ? ' with dismissed' : ''}`);
    return c.json(await listFeedback(c.env.DB, { withDismissed, after: parseFeedbackCursor(c.req.query('after')) }));
  })

  /**
   * Dismisses one piece of feedback from the list, or with `read: false` brings it back:
   * the page's Undo. Nothing is deleted; the row ages out with the rest.
   */
  .post('/admin/feedback/:id/read', requireAuth, zValidator('json', z.object({ read: z.boolean() })), async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id)) return c.json({ error: 'No such feedback' }, 404);
    if (!(await markFeedbackRead(c.env.DB, id, c.req.valid('json').read))) return c.json({ error: 'No such feedback' }, 404);
    return c.body(null, 204);
  })

  /**
   * One account as the list shows it, for the account's own page, which must not need
   * the list: an operator following a link opens one account, and a list that pages
   * holds no promise of having reached it. Logged with both ids like every other read.
   */
  .get('/admin/accounts/:id', requireAuth, async (c) => {
    const email = c.get('user')?.email;
    if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
    const id = c.req.param('id');
    console.log(`[store] operator=${email} account user=${id}`);
    const account = await operatorAccountRow(c.env.DB, id);
    if (!account) return c.json({ error: 'No such account' }, 404);
    // The plan beside the directory's facts, where the instance sells one (MAK-108): the
    // page shows it and comps from it. Read, never made: `planFor` would start a dormant
    // account's fortnight at the operator's glance, and the sweep would mail them about
    // a trial they were never shown. Absent means no trial has started.
    // A lapsed row is told free from read-only by what the account holds, which is one
    // call to its store; one that cannot answer leaves the plan out rather than guess.
    if (billingOn(c.env)) {
      const row = await planRow(c.env.DB, id);
      if (row) account.plan = await accountPlanFor(c.env, id, row, Date.now()).catch(() => undefined);
    }
    return c.json(account);
  })

  /**
   * Comps an account, or ends a comp (MAK-108): the one way an account is paid for
   * without Stripe. A comp is `source = 'comp'`, `plan = 'active'`, an end or null for
   * none, and the storage the operator gives it; Stripe's coupons are for marketing,
   * since a 100% coupon there still asks for a card and charges it when the coupon
   * ends. Ending one sets the row inactive now, which is what a lapsed trial becomes,
   * and subscribing from there is the normal checkout.
   *
   * Refused on an account with a live Stripe subscription: two sources of truth for one
   * row, and the next webhook would write over the comp. The operator cancels in Stripe
   * first. Logged with both ids, as every operator write to someone's account is.
   */
  .post('/admin/accounts/:id/plan', requireAuth, zValidator('json', compBody), async (c) => {
    const target = await operatorAccount(c, c.req.param('id'));
    if (target instanceof Response) return target;
    if (!billingOn(c.env)) return c.json({ error: 'This instance sells no plan, so every account is active for good.' }, 404);
    const body = c.req.valid('json');
    const now = Date.now();
    const row = await planFor(c.env.DB, target, now);
    if (row.source === 'stripe' && row.subscriptionStatus && row.subscriptionStatus !== 'canceled') {
      return c.json({ error: 'This account has a Stripe subscription. Cancel it in Stripe before comping the account.' }, 409);
    }
    if (body.action === 'end') {
      await updatePlan(c.env.DB, target, { plan: 'inactive', planUntil: now }, now);
    } else {
      if (body.until !== null && body.until <= now) return c.json({ error: 'The end date has to be ahead.' }, 400);
      await updatePlan(
        c.env.DB,
        target,
        { plan: 'active', source: 'comp', planUntil: body.until, storageGb: body.storageGb ?? row.storageGb, lapseNotifiedAt: null },
        now,
      );
    }
    console.log(`[billing] operator=${c.get('user')?.email} ${body.action === 'end' ? 'ended the comp of' : 'comped'} user=${target}`);
    // The change has landed whatever the store says next: an ended comp's state is read
    // against the store (`accountPlanFor`), and a store that cannot answer leaves the
    // row's own word rather than a 503 for a change that took.
    const after = await planFor(c.env.DB, target, now);
    return c.json(await accountPlanFor(c.env, target, after, now).catch(() => accountPlanOf(after, now)));
  })

  /**
   * Deletes someone else's account: its files, its store, its `user` row and everything
   * D1 cascades from it, then the directory's tombstone: the deletion a person makes of
   * their own from Settings, by the same code (`deleteAccount`), without the emailed link
   * that proves an account is theirs. For a sign-up that should not exist: a bot, a test
   * account, someone who asked by other means.
   *
   * Not the operator's own: that deletion is Maintenance's, with its link, and this one would
   * end the session it is answering. The account's daily dumps are left in the backups
   * bucket to age out under its lifecycle rule, as they are when a person deletes their
   * own; the page says so before the press.
   *
   * Irreversible, so it requires `?confirm=<the same id>` rather than firing on a bare
   * DELETE, as `purge-notes` requires its word: a stray retry or a URL typed by hand
   * should not be able to delete an account. The id rather than a fixed word, so a
   * confirmed request cannot be pointed at a different account by editing its path.
   *
   * Logged before anything is deleted, with both ids and the address, since afterwards
   * there is no row left to say whose account it was.
   */
  .delete('/admin/accounts/:id', requireAuth, async (c) => {
    const target = await operatorAccount(c, c.req.param('id'));
    if (target instanceof Response) return target;
    if (target === c.get('userId')) {
      // Pointing at Maintenance only where it draws the control: an instance with no mail
      // does not offer a person's own deletion at all (`accountDeletionOffered`).
      const where = accountDeletionOffered(c.env)
        ? 'Delete it from Settings → Maintenance, which confirms by email.'
        : 'An account deletes itself with a link sent by email, and this instance cannot send one.';
      return c.json({ error: `This is your own account. ${where}` }, 400);
    }
    if (c.req.query('confirm') !== target) {
      return c.json({ error: 'Confirmation required', hint: `Repeat this request with ?confirm=${target} to delete this account.` }, 400);
    }
    const row = await c.env.DB.prepare(`SELECT email FROM user WHERE id = ?1`).bind(target).first<{ email: string }>();
    // A directory row with no user is a deletion already made and not yet swept up.
    if (!row) return c.json({ error: 'No such account' }, 404);
    console.log(`[store] operator=${c.get('user')?.email} delete user=${target} email=${row.email}`);
    await deleteAccount(c.env, target);
    return c.json({ deleted: target });
  })

  /**
   * One account's restore history, newest first (`lib/restores.ts`): every wind-back,
   * undo and load, with who asked. The page's list, and its one place to undo the newest.
   */
  .get('/admin/accounts/:id/restores', requireAuth, async (c) => {
    const target = await operatorAccount(c, c.req.param('id'));
    if (target instanceof Response) return target;
    return c.json(await listRestores(c.env.DB, target));
  })

  /**
   * One account's dumps: what is under its `stores/<user>/` prefix in the backups
   * bucket, the daily files and any the load route wrote before a load. The bucket's
   * lifecycle rule deletes a dump after `DUMPS_KEPT_DAYS` (in `@unbent/shared`, since
   * the page states it), so an older one is in the mirror alone. 501 with no bucket, as
   * the load route answers.
   */
  .get('/admin/accounts/:id/dumps', requireAuth, async (c) => {
    const target = await operatorAccount(c, c.req.param('id'));
    if (target instanceof Response) return target;
    const bucket = c.env.BACKUPS;
    if (!bucket) return c.json({ error: 'This instance has no backups bucket bound, so there are no dumps to list.' }, 501);
    const prefix = dumpPrefix(target);
    const dumps: AccountDumps['dumps'] = [];
    for (let cursor: string | undefined; ; ) {
      const page = await bucket.list({ prefix, cursor });
      for (const o of page.objects) dumps.push({ key: o.key, name: o.key.slice(prefix.length), size: o.size, uploadedAt: o.uploaded.toISOString() });
      if (!page.truncated) break;
      cursor = page.cursor;
    }
    // Newest first, by name: a name carries the day it was taken (and the time, for a
    // dump written before a load), which is what "newest" means here: a dump copied
    // back from the mirror is uploaded today and taken weeks ago.
    dumps.sort((a, b) => (a.name < b.name ? 1 : -1));
    return c.json({ dumps } satisfies AccountDumps);
  })

  /**
   * One of those dumps, as a download. The name is the file's under the account's
   * prefix and nothing else (`resolveDumpDownload`, which is the load route's rule for
   * what may be named), so this can only ever hand out a file of the account named.
   */
  .get('/admin/accounts/:id/dumps/:name', requireAuth, async (c) => {
    const target = await operatorAccount(c, c.req.param('id'));
    if (target instanceof Response) return target;
    const bucket = c.env.BACKUPS;
    if (!bucket) return c.json({ error: 'This instance has no backups bucket bound.' }, 501);
    const download = resolveDumpDownload(target, c.req.param('name'));
    if (!download) return c.json({ error: 'Not a dump of this account.' }, 400);
    const object = await bucket.get(download.key);
    if (!object) return c.json({ error: `No dump at ${download.key}.` }, 404);
    return new Response(object.body, {
      headers: {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Length': String(object.size),
        'Content-Disposition': `attachment; filename="${download.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  });

/**
 * A status file from the backups bucket as JSON, or null when no run has written it yet.
 * A file that does not parse (a write cut short) is logged and answered as null too:
 * the alternative is a 500 from the one route that also tells the page whose session
 * this is, which would take the whole tab away over one half's status.
 */
async function readStatus<T>(bucket: R2Bucket, key: string): Promise<T | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  try {
    return (await object.json()) as T;
  } catch (err) {
    console.error(`[backup] ${key} is not readable JSON:`, err);
    return null;
  }
}

/**
 * Every R2 key the account's rows still name, live attachments and tombstones together.
 *
 * Tombstones count as referenced so a file deleted in the last thirty-five days is not
 * taken early: the hourly sweep deletes those on their day, and a restore from before
 * the delete still finds the object (`DeletedBlobs`). Paged because an archive
 * references thousands and an RPC result has a ceiling.
 */
async function referencedBlobKeys(
  attachments: Pick<AttachmentsRepo, 'blobKeys' | 'tombstonedBlobKeys'>,
): Promise<{ referenced: Set<string>; awaitingDeletion: number }> {
  const referenced = new Set<string>();
  for (let after = 0; ; ) {
    const page = await attachments.blobKeys(after, 1000);
    for (const key of page.keys) referenced.add(key);
    if (page.nextRowid === null) break;
    after = page.nextRowid;
  }
  let awaitingDeletion = 0;
  for (let after = ''; ; ) {
    const page = await attachments.tombstonedBlobKeys(after, 1000);
    for (const key of page.keys) referenced.add(key);
    awaitingDeletion += page.keys.length;
    if (page.next === null) break;
    after = page.next;
  }
  return { referenced, awaitingDeletion };
}

/**
 * An operator reading `id`'s account: the operator check, the directory check (a
 * mistyped id must not bootstrap an object; see `operatorTarget`), and the log line
 * with both ids. The routes whose account is in their path call it for every caller,
 * their own account included, since the page is the operator's alone; `operatorTarget`
 * calls it once `?user=` names someone else.
 */
async function operatorAccount(c: Context<AppEnv>, id: string): Promise<string | Response> {
  const email = c.get('user')?.email;
  if (!isOperator(c.env, email)) return c.json({ error: 'Not found' }, 404);
  if (!(await directoryRow(c.env.DB, id))) return c.json({ error: 'No such account' }, 404);
  console.log(`[store] operator=${email} read user=${id}`);
  return id;
}


/**
 * A restore the runtime refused before scheduling anything: 501 where it keeps no history
 * at all (Miniflare, so `pnpm dev`), otherwise 400 with the runtime's own words: a
 * bookmark it does not know, a time it cannot reach. Only for a refusal the object marked
 * (`readRestoreRefusal`); any other failure is not known to be harmless.
 */
function restoreRefused(c: Context<AppEnv>, message: string): Response {
  if (isRestoreUnsupported(message)) {
    return c.json({ error: 'This runtime keeps no history to restore from. Restores work on a deployed instance only.' }, 501);
  }
  return c.json({ error: message }, 400);
}

/**
 * A write to the restore history (`lib/restores.ts`), which must never fail the restore
 * or load it records: the error is logged under `what`, and the answer is null.
 */
async function recording<T>(what: string, write: () => Promise<T>): Promise<T | null> {
  try {
    return await write();
  } catch (err) {
    console.error(`[store] ${what} failed:`, err);
    return null;
  }
}

/**
 * Whose store a `stats` or `dump` reads: the caller's own, or, for an operator naming
 * `?user=`, someone else's: logged, because that is one person reading another's notes.
 * A non-operator naming anyone is answered as if the route did not exist, the way every
 * other "is this mine" check here answers.
 *
 * The name has to be in the directory. `storeFor` gets or creates an object for any
 * string, so a mistyped id would bootstrap a schema, probe D1 and leave an object behind
 * that no directory row knows about and the sweep would never find.
 */
async function operatorTarget(c: Context<AppEnv>): Promise<string | Response> {
  const asked = c.req.query('user');
  const own = c.get('userId')!;
  if (!asked || asked === own) return own;
  return operatorAccount(c, asked);
}
