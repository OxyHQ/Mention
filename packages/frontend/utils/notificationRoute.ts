import type { Href } from '@/lib/navigation/router';
import { validStatementId } from '@/utils/statementId';

interface NotificationSubject {
  type?: string;
  entityType?: string;
  entityId?: string;
}

/**
 * The screen a notification opens for an event, post or private statement.
 * A profile needs the actor's handle, known only to the calling row.
 *
 * One mapping for the in-app row and the push tap, so the two never disagree
 * about where the same notification leads.
 */
export function notificationSubjectHref({
  type,
  entityType,
  entityId,
}: NotificationSubject): Href | null {
  if (type === 'chat_request') return '/chat';
  // A tip opens where the creator sees what they received.
  if (type === 'tip') return '/settings/tips';
  if (!entityId) return null;
  if (type === 'moderation') {
    return entityType === 'statement' && validStatementId(entityId)
      ? `/moderation/appeal/${encodeURIComponent(entityId)}`
      : null;
  }
  if (type === 'event_updated' || type === 'event_cancelled') return `/events/${entityId}`;
  if (entityType === 'post' || entityType === 'reply') return `/p/${entityId}`;
  return null;
}
