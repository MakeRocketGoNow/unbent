import { useEffect, useState } from 'react';
import { Button } from './Button.js';
import { formatMoment, formatNoteDate } from './format-when.js';

/**
 * How far apart the two dates must be for the second to say anything. A note is created
 * and then saved as its first words are typed, so an exact comparison would call every
 * note updated.
 */
const SAME_MOMENT_MS = 60_000;

export interface NoteDatesProps {
  createdAt: number;
  updatedAt: number;
  /**
   * Changed on this device with the server not yet told. `updatedAt` is the server's and
   * stays put until it answers (the next save is checked against it), so its date would
   * sit above text typed since. In words, as the outbox keeps no time to show.
   */
  updatedOffline?: boolean;
  /** Absent where History cannot be opened; the date is then text, and as easy to read. */
  onOpenHistory?: (() => void) | undefined;
}

/**
 * When the note was created and last updated, as one quiet line under its title.
 *
 * Finding either used to mean opening History. Not two rows of the property list below:
 * everything there can be edited, so a row that cannot be reads as broken, and two rows
 * are twice the height. Not in the title row either, whose width comes out of the title
 * on a phone. It scrolls away with the note, so it costs its height only at the top.
 *
 * The updated date opens History, which is the next question it raises. Where that is
 * not possible it is plain text rather than a disabled button: a faded date looks like a
 * date in doubt.
 */
export function NoteDates({ createdAt, updatedAt, updatedOffline = false, onOpenHistory }: NoteDatesProps) {
  // "just now" must not still say so an hour later on a note left open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const updated = `Updated ${formatNoteDate(updatedAt, now)}`;
  return (
    <div className="note-dates">
      <span data-tip={formatMoment(createdAt)}>Created {formatNoteDate(createdAt, now)}</span>
      {(updatedOffline || Math.abs(updatedAt - createdAt) >= SAME_MOMENT_MS) && (
        <>
          <span aria-hidden="true">·</span>
          {updatedOffline ? (
            <span>Updated offline</span>
          ) : onOpenHistory ? (
            <Button variant="quiet" size="small" tip={`${formatMoment(updatedAt)}. Opens History.`} onClick={onOpenHistory}>
              {updated}
            </Button>
          ) : (
            <span data-tip={formatMoment(updatedAt)}>{updated}</span>
          )}
        </>
      )}
    </div>
  );
}
