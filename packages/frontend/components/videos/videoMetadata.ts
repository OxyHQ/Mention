import { getNormalizedUserHandle } from '@oxy.so/core';
import type { TFunction } from 'i18next';
import { toReaderText } from '@mention/shared-types/textEntities';
import { dateDiff, formatDateDiff } from '@/utils/dateUtils';
import { postContentWarning } from '@/utils/postWarning';
import type { WatchPost } from './watchVideo';

export function videoTitleText(value?: string): string {
  return toReaderText(value ?? '').trim();
}

export function videoCardText(post: WatchPost, t: TFunction) {
  const handle = getNormalizedUserHandle(post.user);
  const author = post.user.name?.displayName || (handle ? `@${handle}` : '');
  const title =
    postContentWarning(post) ||
    videoTitleText(post.content.title) ||
    videoTitleText(post.content.text) ||
    author ||
    t('videos.reel', { defaultValue: 'Video' });
  return { title, author };
}

export function videoPublicationDate(createdAt: string, locale: string) {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return { relative: '', absolute: '' };
  const diff = dateDiff(date, Date.now());
  const absolute = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(date);
  const relative =
    diff.unit === 'month' && diff.value >= 12 ? absolute : relativeTime(diff, locale);
  return { relative, absolute };
}

/**
 * "3 hours ago" in `locale`. Hermes, the JavaScript engine of the native apps,
 * has no `Intl.RelativeTimeFormat` (constructing it threw on Android and took
 * /watch to the error screen), so there the label is the compact one post
 * headers use ("3h").
 */
function relativeTime(diff: ReturnType<typeof dateDiff>, locale: string): string {
  const { RelativeTimeFormat } = Intl as { RelativeTimeFormat?: typeof Intl.RelativeTimeFormat };
  if (!RelativeTimeFormat) return formatDateDiff({ diff });
  const { unit, value } = diff;
  return new RelativeTimeFormat(locale, { numeric: unit === 'now' ? 'auto' : 'always' }).format(
    value === 0 ? 0 : -value,
    unit === 'now' ? 'second' : unit,
  );
}

export function videoViewCount(
  t: TFunction,
  locale: string,
  count: number | null | undefined,
  compact = false,
) {
  if (count == null) return '';
  const formattedCount = new Intl.NumberFormat(
    locale,
    compact ? { notation: 'compact' } : undefined,
  ).format(count);
  return t('videos.viewCount', {
    count,
    formattedCount,
    defaultValue_one: '{{formattedCount}} view',
    defaultValue_other: '{{formattedCount}} views',
  });
}
