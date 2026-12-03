import { useAuth } from '@oxy.so/services/ui/client';
import { useCallback, useEffect, useState } from 'react';
import { dismissTopicContext, isTopicContextDismissed } from './topicContextDismissals';

/**
 * Whether the viewer dismissed this version of a topic's notice. `undefined`
 * until storage has answered, so the notice is not painted and then removed.
 */
export function useTopicContextDismissal(topicId: string, contentVersion: string) {
  const { user } = useAuth();
  const viewerId = user?.id;
  const [dismissed, setDismissed] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    let current = true;
    setDismissed(undefined);
    // Storage is best-effort: one that cannot be read answers `false`, never hides the notice.
    void isTopicContextDismissed(viewerId, topicId, contentVersion).then(
      (value) => current && setDismissed(value),
    );
    return () => {
      current = false;
    };
  }, [viewerId, topicId, contentVersion]);

  const dismiss = useCallback(() => {
    setDismissed(true);
    void dismissTopicContext(viewerId, topicId, contentVersion);
  }, [viewerId, topicId, contentVersion]);

  return { dismissed, dismiss };
}
