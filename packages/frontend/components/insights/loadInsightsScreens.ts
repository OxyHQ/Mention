import { toElement } from '@oxy.so/bloom-language/core';
/** The one `import()` of the insights chunk (`./insightsScreens`); see that module. */
export const loadInsightsScreens = () => import('./insightsScreens');

type InsightsScreens = typeof import('./insightsScreens');

/** Each surface, shaped for `React.lazy`. */
export const loadPostInsightsSheet = (): Promise<{
  default: InsightsScreens['PostInsightsSheet'];
}> => loadInsightsScreens().then((module) => ({ default: module.PostInsightsSheet }));
export const loadInsightsView = (): Promise<{ default: InsightsScreens['InsightsView'] }> =>
  loadInsightsScreens().then((module) => ({ default: module.InsightsView }));
export const loadWeeklyRecapContent = () =>
  loadInsightsScreens().then((module) => ({
    default: (
      props: Parameters<typeof module.WeeklyRecapContent> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof module.WeeklyRecapContent>[number]>,
    ) =>
      toElement(
        (
          module.WeeklyRecapContent as (
            ...args: unknown[]
          ) => ReturnType<typeof module.WeeklyRecapContent>
        )(props),
      ),
  }));
