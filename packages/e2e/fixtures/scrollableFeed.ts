import type { Page } from '@playwright/test';

type FeedAuthor = { id: string; username: string; name: { displayName: string } };

const homeAuthor = {
  id: '019e23ee-2d68-7000-8001-000000000079',
  username: 'home-author',
  name: { displayName: 'Home author' },
};

/** Fixed rows so a test can scroll independently of ranking and live data. */
export function scrollableFeedRows(author: FeedAuthor) {
  return Array.from({ length: 30 }, (_, index) => ({
    id: `019e23ee-2d68-7000-8000-${String(index + 100).padStart(12, '0')}`,
    user: author,
    authors: [],
    attachments: {},
    content: {
      text: `Feed geometry row ${index + 1}\nStable content for a scrollable feed.`,
    },
    metadata: {
      visibility: 'public',
      status: 'published',
      createdAt: '2026-10-01T12:00:00Z',
    },
    engagement: { likes: 0, boosts: 0, replies: 0 },
    viewerState: { isOwner: false, isLiked: false, isBoosted: false, isSaved: false },
  }));
}

export async function serveScrollableFeed(page: Page, author: FeedAuthor = homeAuthor) {
  await page.route('**/feed/mtn?**', (route) =>
    route.fulfill({
      json: {
        items: scrollableFeedRows(author),
        hasMore: false,
      },
    }),
  );
}
