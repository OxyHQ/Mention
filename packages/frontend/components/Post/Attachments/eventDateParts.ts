/** The pieces an event card draws from its date: the day, the short month, the year and the time. */
export interface EventDateParts {
  day: number;
  month: string;
  year: number;
  time: string;
}

/**
 * Splits an event's ISO date into what `PostAttachmentEvent` shows, or `null` when it does not parse.
 *
 * It stays in TS because the month and time come from the runtime's `toLocaleString` with the
 * `'default'` locale, and the card must keep drawing exactly what it drew before.
 */
export function eventDateParts(date: string | Date): EventDateParts | null {
  let d: Date;
  try {
    d = typeof date === 'string' ? new Date(date) : date;
  } catch {
    return null;
  }
  if (Number.isNaN(d.getTime())) return null;
  return {
    day: d.getDate(),
    month: d.toLocaleString('default', { month: 'short' }),
    year: d.getFullYear(),
    time: d.toLocaleTimeString('default', { hour: '2-digit', minute: '2-digit', hour12: true }),
  };
}
