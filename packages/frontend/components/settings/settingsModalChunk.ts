/**
 * The Settings dialog's own chunk, shared by the lazy component that renders it
 * and by the screens that expect it to be opened next.
 */
export const loadSettingsModal = () => import('./MentionSettingsModal');

/**
 * Downloads the dialog before it is asked for. Without it the first press on a
 * slow connection shows nothing until the chunk arrives, and reads as a press
 * that did not work. A failure is left to the open request, which loads again.
 */
export function preloadSettingsModal(): void {
  void loadSettingsModal().catch(() => undefined);
}
