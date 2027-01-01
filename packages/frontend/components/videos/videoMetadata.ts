import type { TFunction } from 'i18next';
import { toReaderText } from '@mention/shared-types/textEntities';
import {
  formatCompactNumber,
  formatGregorian,
  formatInteger,
  formatRelativeTime,
} from '@oxy.so/bloom/locale';
import { dateDiff } from '@/utils/dateUtils';

export function videoTitleText(value?: string): string {
  return toReaderText(value ?? '').trim();
}

export const WATCH_DESCRIPTION_PREVIEW = 110;

/** Promote a short first line and keep the rest linkified below the actions. */
export function watchVideoText(title?: string, text?: string) {
  const written = videoTitleText(title);
  const caption = text?.trim() ?? '';
  const normalized = (value: string) => videoTitleText(value).replace(/\s+/g, ' ');
  if (written && normalized(written) === normalized(caption)) {
    return { heading: written, description: '' };
  }
  const lineBreak = caption.search(/[\r\n]/);
  const firstLine = videoTitleText(lineBreak < 0 ? caption : caption.slice(0, lineBreak));
  if (
    written
      ? normalized(written) !== normalized(firstLine)
      : Array.from(firstLine).length > WATCH_DESCRIPTION_PREVIEW
  ) {
    return { heading: written, description: caption };
  }
  return {
    heading: written || firstLine,
    description: lineBreak < 0 ? '' : caption.slice(lineBreak).trimStart(),
  };
}

export function videoPublicationDate(createdAt: string, locale: string) {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return { relative: '', absolute: '' };
  const now = Date.now();
  const { unit, value } = dateDiff(date, now);
  const absolute =
    formatGregorian(date, locale, { year: 'numeric', month: 'long', day: 'numeric' }) ??
    date.toLocaleDateString();
  const relative =
    unit === 'month' && value >= 12
      ? absolute
      : formatRelativeTime(date, locale, { now, numeric: 'always' });
  return { relative, absolute };
}

export function videoViewCount(
  t: TFunction,
  locale: string,
  count: number | null | undefined,
  compact = false,
) {
  if (count == null) return '';
  const formattedCount = compact
    ? formatCompactNumber(count, locale)
    : formatInteger(count, locale);
  return t('videos.viewCount', {
    count,
    formattedCount,
    defaultValue_one: '{{formattedCount}} view',
    defaultValue_other: '{{formattedCount}} views',
  });
}
