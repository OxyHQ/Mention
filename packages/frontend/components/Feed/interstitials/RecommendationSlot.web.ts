import { lazy } from 'react';

// A visitor who never reaches a recommendation slot needs none of the cards.
export const RecommendationSlot = lazy(() => import('./FeedInterstitial'));
