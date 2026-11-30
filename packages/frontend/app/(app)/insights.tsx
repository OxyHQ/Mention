import { toElement } from '@oxy.so/bloom-language/core';
import { InsightsScreen } from './insights.bloom';

/**
 * The `/insights` route. The screen is `insights.bloom`, beside this file; this file is only what
 * Expo Router needs to find it: expo-router's route discovery (`expo-router/_ctx*`) matches
 * `.[tj]sx?` files only, so a `.bloom` module under `app/` is not a route by itself, and a route's
 * default export must be a React component, where a Bloom view is a node factory.
 */
export default function InsightsRoute() {
  return toElement(InsightsScreen());
}
