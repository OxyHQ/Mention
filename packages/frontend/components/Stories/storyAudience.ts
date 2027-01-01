import { useSyncExternalStore } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import type { StoryLink } from './storyLink';

export interface StoryAudienceProps {
  /** The reader for whom the server hydrated the story. Absent in a local preview. */
  viewer?: string;
  disabled?: boolean;
  open?: (target: StoryLink) => void;
}

export function useStoryAudience({ viewer, disabled, open }: StoryAudienceProps) {
  const { user, canUsePrivateApi } = useAuth();
  const account = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  const reader =
    viewer && viewer === account && user?.id === viewer && canUsePrivateApi ? viewer : undefined;
  return {
    reader,
    open:
      reader && !disabled && open
        ? (target: StoryLink) => {
            if (currentAccountId() === reader) open(target);
          }
        : undefined,
  };
}
