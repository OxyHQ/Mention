/**
 * What a profile says of a person's highlights (`GET /profile/design/:userId`): how many they keep,
 * the hint that their row is coming (`highlightsCount`), and, to the owner alone, whether they have
 * any story to make one from (`hasStories`). Its own module so the public profile route does not
 * load the stories service and everything it reaches.
 */

import { countHighlights, hasArchivedStory } from '../../db/stories/highlightRepository';

export function highlightsCountOf(authorId: string): Promise<number> {
  return countHighlights(authorId);
}

export function hasStoriesOf(authorId: string): Promise<boolean> {
  return hasArchivedStory(authorId);
}
