import { displayNameOrHandle as bloomDisplayNameOrHandle } from '@/Sources/MentionCore/DisplayName.bloom';

/**
 * Identity-resolution policy: the entity's display name when it has one (after
 * trimming), otherwise the supplied handle/username fallback.
 *
 * Centralizes the "display name else handle" coalesce that is otherwise repeated
 * across profile, feed, picker, and notification surfaces, so every site applies
 * the exact same rule. The fallback target stays caller-supplied (some sites use
 * `username`, some `@handle`, some another name). The rule is MentionCore's
 * (`Sources/MentionCore/DisplayName.bloom`), which `.bloom` views call; TS reads it here.
 */
export function displayNameOrHandle(
  displayName: string | null | undefined,
  fallback: string,
): string {
  return bloomDisplayNameOrHandle(displayName ?? undefined, fallback);
}
