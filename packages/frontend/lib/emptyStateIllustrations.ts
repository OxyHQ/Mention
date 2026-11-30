import type { ImageProps } from 'expo-image';

// Bundle the artwork with Expo so empty states never depend on the sticker catalogue.
export const EMPTY_STATE_ILLUSTRATIONS = {
  access: require('@/assets/illustrations/empty-states/access.webp'),
  journal: require('@/assets/illustrations/empty-states/journal.webp'),
  discovery: require('@/assets/illustrations/empty-states/discovery.webp'),
  rooms: require('@/assets/illustrations/empty-states/rooms.webp'),
  activity: require('@/assets/illustrations/empty-states/activity.webp'),
  analytics: require('@/assets/illustrations/empty-states/analytics.webp'),
  general: require('@/assets/illustrations/empty-states/general.webp'),
  feed: require('@/assets/illustrations/empty-states/feed.webp'),
  conversation: require('@/assets/illustrations/empty-states/conversation.webp'),
  people: require('@/assets/illustrations/empty-states/people.webp'),
  notifications: require('@/assets/illustrations/empty-states/notifications.webp'),
  search: require('@/assets/illustrations/empty-states/search.webp'),
  media: require('@/assets/illustrations/empty-states/media.webp'),
  collections: require('@/assets/illustrations/empty-states/collections.webp'),
  discover: require('@/assets/illustrations/empty-states/discover.webp'),
  writing: require('@/assets/illustrations/empty-states/writing.webp'),
  work: require('@/assets/illustrations/empty-states/work.webp'),
  privacy: require('@/assets/illustrations/empty-states/privacy.webp'),
  commerce: require('@/assets/illustrations/empty-states/commerce.webp'),
  insights: require('@/assets/illustrations/empty-states/insights.webp'),
  unavailable: require('@/assets/illustrations/empty-states/unavailable.webp'),
  offline: require('@/assets/illustrations/empty-states/offline.webp'),
  notFound: require('@/assets/illustrations/empty-states/notFound.webp'),
} satisfies Record<string, ImageProps['source']>;

export type EmptyStateIllustration = keyof typeof EMPTY_STATE_ILLUSTRATIONS;
