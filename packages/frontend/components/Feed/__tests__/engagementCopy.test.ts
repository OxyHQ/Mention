/**
 * The copy OxyHQ/Mention#1140 found wrong, read through a REAL i18next with the
 * shipped catalogs rather than a key-echoing mock — the defects were in what the
 * catalogs said and how they pluralised, which a mock cannot see.
 *
 *  - An empty thread read "No posts yet" over "No replies yet. Be the first to
 *    reply!" — two headlines, in English only.
 *  - Counters read "1 Reposts", "1 Replies".
 */
import i18next, { type TFunction } from 'i18next';
import en from '@/locales/en.json';
import ru from '@/locales/ru.json';
import { emptyCopy } from '../FeedEmptyState';

jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'EmptyState' }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));

let t: TFunction;
let tRu: TFunction;

beforeAll(async () => {
  const instance = i18next.createInstance();
  await instance.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en }, ru: { translation: ru } },
    interpolation: { escapeValue: false },
  });
  t = instance.getFixedT('en');
  tRu = instance.getFixedT('ru');
});

describe('empty feed copy', () => {
  it('an empty THREAD says one thing, about replies, and invites one', () => {
    expect(emptyCopy(t, 'replies', { isThread: true })).toEqual({
      title: 'No replies yet',
      subtitle: 'Be the first to reply!',
    });
  });

  it('does not suggest following people for an empty public topic or feed', () => {
    for (const type of [
      'hashtag',
      'trend|example|top',
      'trending',
      'feedgen|at://example/feed/one',
    ] as const) {
      expect(emptyCopy(t, type)).toEqual(emptyCopy(t, 'custom'));
    }
    expect(emptyCopy(t, 'following').subtitle).toBe('Start following people to see their posts.');
  });

  it('explains an empty source feed in the language of the attribution', () => {
    const source = 'topicstat|sample-topic|sample-stat';
    expect(emptyCopy(t, source).subtitle).toBe(en.topicContext.stat.noPosts);
    expect(emptyCopy(tRu, source).subtitle).toBe(ru.topicContext.stat.noPosts);
  });

  it('a profile’s Replies tab does not invite a reply to nothing', () => {
    const copy = emptyCopy(t, 'replies');
    expect(copy.title).toBe('No replies yet');
    expect(copy.subtitle).not.toMatch(/first to reply/i);
  });

  it('never titles a non-post list "No posts yet"', () => {
    for (const type of ['replies', 'reposts', 'likes', 'media', 'mentions'] as const) {
      expect(emptyCopy(t, type).title).not.toBe('No posts yet');
    }
    expect(emptyCopy(t, 'saved').title).toBe('No saved posts yet');
  });

  it('gives the profile mentions tab its own copy', () => {
    expect(emptyCopy(t, 'mentions')).toEqual({
      title: 'No mentions yet',
      subtitle: 'Posts that mention this account will show up here.',
    });
  });

  it('is translated, not English', () => {
    const copy = emptyCopy(tRu, 'replies', { isThread: true });
    expect(copy.title).toBe('Ответов пока нет');
    expect(copy.subtitle).not.toBe('Be the first to reply!');
  });
});

describe('counter labels follow the language’s plural rules', () => {
  it('reads "1 Repost", "1 Reply", "1 Post" in English, and the plural otherwise', () => {
    expect(t('profile.stats.reposts', { count: 1 })).toBe('Repost');
    expect(t('profile.stats.reposts', { count: 2 })).toBe('Reposts');
    expect(t('profile.stats.replies', { count: 1 })).toBe('Reply');
    expect(t('profile.stats.replies', { count: 0 })).toBe('Replies');
    expect(t('profile.stats.posts', { count: 1 })).toBe('Post');
    expect(t('profile.stats.posts', { count: 7 })).toBe('Posts');
  });

  it('uses every Russian category, not an English one/other split', () => {
    expect(tRu('profile.stats.replies', { count: 1 })).toBe('Ответ');
    expect(tRu('profile.stats.replies', { count: 3 })).toBe('Ответа');
    expect(tRu('profile.stats.replies', { count: 5 })).toBe('Ответов');
  });
});
