import { useSyncExternalStore } from 'react';
import { type KeyDownEvent, Platform } from 'react-native';
import type { PostUser } from '@mention/shared-types/post';
import { getNormalizedUserHandle } from '@oxy.so/core';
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

export function storyProfile(user: PostUser) {
  const handle = getNormalizedUserHandle(user);
  const name = handle ? `@${handle}` : user.name?.displayName || user.id;
  const link: StoryLink | undefined =
    handle && !/[\s/\\?#%]/.test(handle) ? { href: `/@${handle}` } : undefined;
  return { name, link };
}

/** RN Web leaves Enter to the browser for a link. These links go through
 * the current reader's open callback and have no native anchor to activate. */
export function storyLinkAction(onPress?: () => void) {
  if (!onPress) return { disabled: true, accessibilityRole: 'text' as const };
  const action = { accessibilityRole: 'link' as const, onPress };
  if (Platform.OS !== 'web') return action;
  return {
    ...action,
    onKeyDown(event: KeyDownEvent) {
      const { key, repeat, isComposing } = event.nativeEvent;
      if (key !== 'Enter' || repeat || isComposing || event.defaultPrevented) return;
      event.preventDefault();
      onPress();
    },
  };
}
