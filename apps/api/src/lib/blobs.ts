import { userPrefix } from './repo.js';

/**
 * Bulk R2 housekeeping, shared by every path that deletes objects rather than metadata.
 *
 * R2 has no foreign keys, so anything that removes rows has to remove the objects itself,
 * and each caller meets the same two limits: `list()` returns at most 1000 keys per call
 * and `delete()` accepts at most 1000 per call. That arithmetic lives here because it was
 * written twice before this file existed (once in the admin sweep and once in account
 * deletion), and a limit learned in one copy would not have reached the other.
 */

/**
 * How long a stored object is too new for the orphan sweep to touch.
 *
 * The sweep lists every referenced key, then every object in the bucket, then deletes
 * the difference. An upload writes the object first and the row after (`storeAttachment`):
 * between those two, and after the row if it lands while the sweep is still listing, the
 * object has no row in the snapshot and would be deleted while the note still names it.
 * Ten minutes is longer than that gap on any account, so a file whose row exists is in
 * the snapshot or is skipped as fresh; a crash between put and record is still cleaned
 * on a later pass. Listing the keys again immediately before delete is the other half,
 * for a row that landed during the first walk of a large account.
 *
 * Age rather than a lock around uploads: the sweep is a person pressing Maintenance, the
 * uploads are the import and the share sheet, and holding either for the other would
 * stall a 3 GB import behind a button they may never press. Skipping young objects
 * was preferred to deleting from the first snapshot, which is what took the file.
 */
export const GC_BLOB_MIN_AGE_MS = 10 * 60 * 1000;

/**
 * Keys in the bucket that no row names and that are old enough to be real leftovers,
 * not an upload that has not yet recorded its row.
 *
 * `uploaded` missing is treated as old: production objects always have it, and a test
 * double that omitted it should still be able to clean a leftover.
 */
export function orphanKeys(
  objects: ReadonlyArray<{ key: string; uploaded?: Date }>,
  referenced: ReadonlySet<string>,
  now = Date.now(),
  minAgeMs = GC_BLOB_MIN_AGE_MS,
): string[] {
  return objects
    .filter((obj) => {
      if (referenced.has(obj.key)) return false;
      const at = obj.uploaded?.getTime();
      return at === undefined || now - at >= minAgeMs;
    })
    .map((obj) => obj.key);
}

/** R2 accepts up to 1000 keys per delete call; batch to stay under that limit. */
export async function deleteKeys(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) {
    await bucket.delete(keys.slice(i, i + 1000));
  }
}

/**
 * Deletes every object a user owns.
 *
 * A page at a time, rather than listing the whole account and then deleting what was
 * found. An imported archive is thousands of files, and buffering their keys held the
 * account's entire key space in a Worker's 128MB to no purpose: a page is already
 * independently deletable, and is already at the size `delete()` accepts, so nothing on
 * top of it needs batching. Deleting keys the cursor has passed does not disturb the
 * pagination.
 *
 * The prefix is derived from the user id, so no object outside the account's own
 * directory can be reached from here.
 */
export async function deleteUserBlobs(bucket: R2Bucket, userId: string): Promise<void> {
  const prefix = userPrefix(userId);
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length > 0) {
      await bucket.delete(page.objects.map((o) => o.key));
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
}

/**
 * One page of `deleteUserBlobs`: at most two R2 calls, a list and a delete, and whether
 * anything may be left under the prefix. For the sweep, which finishes a deleted
 * account's files inside a fixed number of subrequests and cannot spend two per thousand
 * on an account that turned out to hold an archive; it comes back on its next walk for
 * the rest. No cursor is carried between calls, because there is nothing to carry: what
 * this page listed it deleted, so the next list starts at whatever is still there.
 *
 * `limit` is R2's own ceiling, and a parameter only so a test can make a page short.
 */
export async function deleteUserBlobsPage(bucket: R2Bucket, userId: string, limit = 1000): Promise<{ deleted: number; more: boolean }> {
  const page = await bucket.list({ prefix: userPrefix(userId), limit });
  if (page.objects.length > 0) {
    await bucket.delete(page.objects.map((o) => o.key));
  }
  return { deleted: page.objects.length, more: page.truncated };
}
