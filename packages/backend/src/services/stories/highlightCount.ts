/**
 * How many highlights a person keeps: the profile's hint that their row is coming
 * (`GET /profile/design/:userId`'s `highlightsCount`). Its own module so the public profile route
 * does not load the stories service and everything it reaches.
 */

import { countHighlights } from '../../db/stories/highlightRepository';

export function highlightsCountOf(authorId: string): Promise<number> {
  return countHighlights(authorId);
}
