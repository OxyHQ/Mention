/**
 * A configured calendar date (`YYYY-MM-DD`) in the reader's language.
 *
 * Read as UTC and formatted as UTC: the date is a day, not a moment, so it must
 * not move with the reader's time zone.
 */
export function formatTopicDate(
  isoDate: string,
  locale: string,
  month: 'long' | 'short' = 'long',
): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month,
    year: 'numeric',
    timeZone: 'UTC',
  };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    // An unknown language tag: the default formatting is still a correct date.
    return new Intl.DateTimeFormat(undefined, options).format(date);
  }
}
