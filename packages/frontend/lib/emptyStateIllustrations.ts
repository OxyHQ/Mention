import { lazyIllustration } from '@/assets/illustrations/ThemedIllustration';

// Load only the vector geometry that the current empty state draws.
export const EMPTY_STATE_ILLUSTRATIONS = {
  access: lazyIllustration(() => import('@/assets/illustrations/empty-states/access.svg.json')),
  journal: lazyIllustration(() => import('@/assets/illustrations/empty-states/journal.svg.json')),
  discovery: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/discovery.svg.json'),
  ),
  rooms: lazyIllustration(() => import('@/assets/illustrations/empty-states/rooms.svg.json')),
  activity: lazyIllustration(() => import('@/assets/illustrations/empty-states/activity.svg.json')),
  analytics: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/analytics.svg.json'),
  ),
  general: lazyIllustration(() => import('@/assets/illustrations/empty-states/general.svg.json')),
  feed: lazyIllustration(() => import('@/assets/illustrations/empty-states/feed.svg.json')),
  conversation: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/conversation.svg.json'),
  ),
  people: lazyIllustration(() => import('@/assets/illustrations/empty-states/people.svg.json')),
  membership: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/membership.svg.json'),
  ),
  notifications: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/notifications.svg.json'),
  ),
  search: lazyIllustration(() => import('@/assets/illustrations/empty-states/search.svg.json')),
  media: lazyIllustration(() => import('@/assets/illustrations/empty-states/media.svg.json')),
  collections: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/collections.svg.json'),
  ),
  discover: lazyIllustration(() => import('@/assets/illustrations/empty-states/discover.svg.json')),
  writing: lazyIllustration(() => import('@/assets/illustrations/empty-states/writing.svg.json')),
  work: lazyIllustration(() => import('@/assets/illustrations/empty-states/work.svg.json')),
  privacy: lazyIllustration(() => import('@/assets/illustrations/empty-states/privacy.svg.json')),
  commerce: lazyIllustration(() => import('@/assets/illustrations/empty-states/commerce.svg.json')),
  insights: lazyIllustration(() => import('@/assets/illustrations/empty-states/insights.svg.json')),
  unavailable: lazyIllustration(
    () => import('@/assets/illustrations/empty-states/unavailable.svg.json'),
  ),
  offline: lazyIllustration(() => import('@/assets/illustrations/empty-states/offline.svg.json')),
  notFound: lazyIllustration(() => import('@/assets/illustrations/empty-states/notFound.svg.json')),
};

export type EmptyStateIllustration = keyof typeof EMPTY_STATE_ILLUSTRATIONS;
