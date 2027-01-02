// Only the Android entry point loads the native widget bridge and prepares feed snapshots.
export const feedWidget: typeof import('./feedWidgetSync') | null = null;
