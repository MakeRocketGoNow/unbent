import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { attachmentsQuery } from './queries.js';

/**
 * The names of every file a note has, from the same list `usePdfAttachments` reads, and
 * the same fetch: React Query shares it between the two.
 *
 * For the rich editor, which draws a picture again once its file is in this list: a note
 * made from a dropped file links the file before the upload lands, so the picture can be
 * asked for, and fail, before the file exists. Empty until the list arrives.
 */
export function useAttachmentFilenames(noteId: string): ReadonlySet<string> {
  const { data: files } = useQuery(attachmentsQuery(noteId));

  return useMemo(() => new Set((files ?? []).map((f) => f.filename)), [files]);
}
