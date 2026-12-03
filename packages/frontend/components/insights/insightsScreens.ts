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
 *
 * Alia's sheet draws its charts (a quote, a generated chart) with two of the same cards, so it takes
 * them from here too (`insightsChartCards`, handed to `@gemies/sdk/ask/lean`): had the sheet
 * brought its own, the two chunks would share them and they would be back in `__common`.
 */
export { default as PostInsightsSheet } from '@/components/Post/PostInsightsSheet';
export { InsightsView } from './InsightsView';
export { WeeklyRecapContent } from './WeeklyRecapContent.bloom';
export { BarListCard, LineChartCard } from '@oxy.so/bloom/chart-cards';
