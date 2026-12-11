/**
 * Whether search engines may show a hashtag's page (`/hashtag/<tag>`): `indexed` while some post Mention would list
 * carries it, `empty` when none does (a soft 404), `adult` when the tag or its newest posts are adult
 * (`indexability.ts`). The web shell's page says it in its robots and JSON-LD (`mapHashtagOg`), and the API's
 * hashtag feed carries it as `indexing` on its first page, so the app's head says the same once the reader moved
 * inside the app. `tag` is normalized (`normalizeHashtag`).
 */
import { isAdultHashtag } from '../moderation/contentClassification/adultLexicon';
import { hashtagIsMostlyAdult } from './recentPostSample';
import { hashtagHasListablePosts } from './seoSitemap';
import { getShellCached } from './webShellOgCache';
import type { HashtagVerdict } from './webShellRenderer';

export async function hashtagVerdict(tag: string): Promise<HashtagVerdict> {
  if (isAdultHashtag(tag)) return 'adult';
  const found = await getShellCached<{ verdict: HashtagVerdict }>(
    `hashtag:v2:${tag}`,
    async () => {
      if (!(await hashtagHasListablePosts(tag))) return { verdict: 'empty' };
      return { verdict: (await hashtagIsMostlyAdult(tag)) ? 'adult' : 'indexed' };
    },
    { rethrow: true },
  );
  return found?.verdict ?? 'empty';
}
