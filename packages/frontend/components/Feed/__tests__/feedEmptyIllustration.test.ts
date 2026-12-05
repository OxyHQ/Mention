import type { FeedType } from '@mention/shared-types';
import {
  EMPTY_STATE_ILLUSTRATIONS,
  type EmptyStateIllustration,
} from '@/lib/emptyStateIllustrations';
import { feedEmptyIllustration } from '../FeedEmptyState.bloom';

jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: 'EmptyState' }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));

describe('feedEmptyIllustration', () => {
  it.each<[FeedType, EmptyStateIllustration]>([
    ['following', 'feed'],
    ['for_you', 'feed'],
    ['explore', 'discover'],
    ['hashtag', 'feed'],
    ['custom', 'feed'],
    ['posts', 'feed'],
    ['replies', 'conversation'],
    ['media', 'media'],
    ['videos', 'media'],
    ['likes', 'conversation'],
    ['reposts', 'feed'],
    ['mentions', 'conversation'],
    ['saved', 'collections'],
    ['trending', 'feed'],
  ])('%s uses the bundled %s illustration', (type, illustration) => {
    expect(feedEmptyIllustration(type)).toBe(illustration);
    expect(EMPTY_STATE_ILLUSTRATIONS[illustration]).toBeDefined();
  });
});
