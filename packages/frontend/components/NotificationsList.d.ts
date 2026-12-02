// tsc's view of the list's MODULE fork. Metro and Jest resolve `NotificationsList.native.bloom`
// (FlashList and the LayoutScroll wheel bridge) or `NotificationsList.web.bloom` (window
// virtualizer under the document scroller, no wheel bridge) from `@/components/NotificationsList`.
// A `.d.ts` is no source file to them, where a base `NotificationsList.tsx` won over both:
// `bloom` is Metro's last sourceExt, and it tries every platform of `tsx` first.
export { NotificationsList, type NotificationsListProps } from './NotificationsList.web.bloom';
