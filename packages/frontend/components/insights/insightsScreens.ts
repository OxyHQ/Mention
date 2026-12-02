/**
 * Every insights surface, as ONE async chunk.
 *
 * The post insights sheet, the insights dashboard (`/insights` and
 * `/c/<handle>/insights`) and the weekly recap each load lazily, but each was
 * its own chunk, and all three draw with Bloom's chart cards. Expo's web export
 * hoists a module that two async chunks share into `__common`, which every
 * page load downloads first, so the chart cards (~63 KB of startup JavaScript)
 * shipped to every reader. Loaded through this one module, they arrive with
 * the first insights surface someone opens. Reach it only through
 * `loadInsightsScreens` (its one `import()`): a static importer would put the
 * whole chunk back into the startup path. The `deferredSources` gate in
 * `bundle-budgets.json` holds it out.
 */
export { default as PostInsightsSheet } from '@/components/Post/PostInsightsSheet';
export { InsightsView } from './InsightsView';
export { WeeklyRecapContent } from './WeeklyRecapContent.bloom';
