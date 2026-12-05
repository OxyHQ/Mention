/**
 * Figures in served text.
 *
 * No number a topic states about the world is written into its text. A
 * placeholder, `{killed}`, stands in for it, and the value is put there when the
 * text is served, from the same figure the stat beside it shows, so the two can
 * never disagree. `{date}` is the date of that figure.
 */

const PLACEHOLDER = /\{([^{}]*)\}/g;

/** The placeholder names a text uses, in order. */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '');
}

/** Whether `text` has a brace that is not part of a well-formed placeholder. */
export function hasStrayBrace(text: string): boolean {
  return /[{}]/.test(text.replace(PLACEHOLDER, ''));
}

/** `text` with every placeholder replaced; a name with no value is left as written. */
export function fillTemplate(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? (values[name] as string) : placeholder,
  );
}

/** A count with the language's thousands separator, in every language even for four digits. */
export function formatFigure(value: number, locale: string): string {
  // `'always'` is ES2023; the lib this package compiles against still types a boolean.
  const options = { useGrouping: 'always' } as unknown as Intl.NumberFormatOptions;
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return new Intl.NumberFormat('en', options).format(value);
  }
}

/**
 * A calendar date as day, short month, year (`2 dic 2026`, `2 Dec 2026`). The day
 * is a day, not a moment, so it is read and written as UTC. English is written
 * day first, as the rest of a topic's text writes its dates.
 */
export function formatFigureDate(isoDate: string, locale: string): string {
  const tag = locale === 'en' ? 'en-GB' : locale;
  const date = new Date(`${isoDate}T00:00:00Z`);
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  };
  try {
    return new Intl.DateTimeFormat(tag, options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-GB', options).format(date);
  }
}
