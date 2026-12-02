/**
 * Label severity and moderation action types, and the raw severity swatches the
 * labeler detail screen (`app/(app)/moderation/labelers/[id].tsx`) paints with.
 */
export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type LabelActionType = 'show' | 'warn' | 'blur' | 'hide';

/** Raw severity swatches, by severity. */
export const SEVERITY_COLORS: Record<Severity, string> = {
  low: '#6b7280',
  medium: '#f59e0b',
  high: '#f97316',
  critical: '#ef4444',
};
