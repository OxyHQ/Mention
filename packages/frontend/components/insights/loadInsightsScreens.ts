// One import keeps the cards shared by Insights and Ask Gemies out of Metro's startup chunk.
export const loadInsightsScreens = () => import('./insightsScreens');
