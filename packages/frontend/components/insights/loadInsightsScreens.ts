/** The one `import()` of the insights chunk (`./insightsScreens`); see that module. */
export const loadInsightsScreens = () => import('./insightsScreens');

/** Each surface, shaped for `React.lazy`. */
export const loadPostInsightsSheet = () =>
  loadInsightsScreens().then((module) => ({ default: module.PostInsightsSheet }));
export const loadInsightsView = () =>
  loadInsightsScreens().then((module) => ({ default: module.InsightsView }));
export const loadWeeklyRecapContent = () =>
  loadInsightsScreens().then((module) => ({ default: module.WeeklyRecapContent }));
