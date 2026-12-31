import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createClient } from './client.js';

/**
 * The attachment-links rewrite after an ENEX import. A 409 means the note was saved
 * since it was created, and must not fail the import or the files already uploaded
 * look lost. See `import.ts`.
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createClient.updateBody', () => {
  it('keeps a body that was saved since the note was created', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'stale', stale: {} }), { status: 409 })),
    );
    const client = createClient('https://notes.example', 'token');
    await expect(client.updateBody!('note-1', '## Attachments\n', 1_700_000_000)).resolves.toBeUndefined();
  });

  it('still fails when the server is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const client = createClient('https://notes.example', 'token');
    await expect(client.updateBody!('note-1', 'body', 1)).rejects.toBeInstanceOf(ApiError);
  });
});
