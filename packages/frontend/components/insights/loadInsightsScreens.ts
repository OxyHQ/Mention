/** The one `import()` of the insights chunk (`./insightsScreens`); see that module. */
export const loadInsightsScreens = () => import('./insightsScreens');

type InsightsScreens = typeof import('./insightsScreens');

/** Each surface, shaped for `React.lazy`. */
export const loadPostInsightsSheet = (): Promise<{
  default: InsightsScreens['PostInsightsSheet'];
}> => loadInsightsScreens().then((module) => ({ default: module.PostInsightsSheet }));
export const loadInsightsView = (): Promise<{ default: InsightsScreens['InsightsView'] }> =>
  loadInsightsScreens().then((module) => ({ default: module.InsightsView }));
export const loadWeeklyRecapContent = (): Promise<{
  default: InsightsScreens['WeeklyRecapContent'];
}> => loadInsightsScreens().then((module) => ({ default: module.WeeklyRecapContent }));
