import { lazy, Suspense, type ReactNode, type ComponentProps } from 'react';
import Animated from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { StoryCollection, StoryRing } from '@oxy.so/bloom/chat-indicators';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import type { ProfileHeaderBaseProps } from '@/components/Profile/types';
import DefaultAvatar from '@/assets/images/default-avatar.jpg';
import { storyName } from './tray';
import { useStoryReel } from './useStoryReel';

const StoryDialog = lazy(() => import('./StoryDialog'));
const GAP = 2.5;
const STROKE = 2.5;

interface RingProps extends Pick<ProfileHeaderBaseProps, 'account' | 'avatarUri'> {
  author: string;
  viewer: string;
  diameter: number;
  frameStyle: ComponentProps<typeof Animated.View>['style'];
  children: ReactNode;
}

/** Keep the profile's existing cutout, motion and photo fallback at every size. */
export default function ProfileStoryRing({
  viewer,
  author,
  diameter,
  account,
  avatarUri,
  frameStyle,
  children,
}: RingProps) {
  const { t } = useTranslation();
  const { group, open, dialog } = useStoryReel({ source: 'profile', author, viewer });
  if (!group) return children;
  const size = diameter - 2 * (STROKE + GAP);
  return (
    <StoryCollection activeId={dialog?.position.group.user.id}>
      <Animated.View style={frameStyle}>
        <StoryRing
          storyId={author}
          size={size}
          state={group.allSeen ? 'seen' : group.closeFriends ? 'closeFriends' : 'unseen'}
          thickness={STROKE}
          gap={GAP}
          onPress={open}
          accessibilityLabel={t('stories.openProfile', { name: storyName(group) })}
          testID="profile-story-ring"
        >
          <AccountAvatar
            account={account}
            source={avatarUri ?? group.user.avatar ?? undefined}
            fallbackSource={DefaultAvatar}
            variant={MEDIA_VARIANT_AVATAR_LG}
            size={size}
            shape="circle"
          />
        </StoryRing>
      </Animated.View>
      {dialog && (
        <Suspense fallback={null}>
          <StoryDialog {...dialog} />
        </Suspense>
      )}
    </StoryCollection>
  );
}
