/**
 * The casualty figures a topic can state, and the public answer they are read
 * from.
 *
 * The answer is trusted for nothing but these fields: each must be a non-negative
 * whole number and the date a calendar date, or the whole answer is discarded
 * and the last stored snapshot keeps being served.
 */

export const CASUALTY_FIGURES = ['killed', 'children', 'injured'] as const;
export type CasualtyFigure = (typeof CASUALTY_FIGURES)[number];

/** The one series the sync reads. A topic names a series in its `figures`. */
export const GAZA_SERIES = 'gaza';

/** The stored `source` of a snapshot taken from {@link TECH_FOR_PALESTINE_URL}. */
export const TECH_FOR_PALESTINE_SOURCE = 'tech-for-palestine';
export const TECH_FOR_PALESTINE_URL = 'https://data.techforpalestine.org/api/v3/summary.json';

export interface CasualtyCounts {
  killed: number;
  children: number;
  injured: number;
  /** ISO date the counts describe. */
  lastUpdate: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The Gaza counts in a Tech for Palestine summary, or `null` when any is missing or malformed. */
export function parseTechForPalestineSummary(answer: unknown): CasualtyCounts | null {
  const gaza = (answer as { gaza?: unknown } | null)?.gaza as
    | {
        killed?: { total?: unknown; children?: unknown };
        injured?: { total?: unknown };
        last_update?: unknown;
      }
    | undefined;
  if (typeof gaza !== 'object' || gaza === null) return null;
  const killed = gaza.killed?.total;
  const children = gaza.killed?.children;
  const injured = gaza.injured?.total;
  const lastUpdate = gaza.last_update;
  if (!isCount(killed) || !isCount(children) || !isCount(injured) || !isCalendarDate(lastUpdate)) {
    return null;
  }
  return { killed, children, injured, lastUpdate };
}
