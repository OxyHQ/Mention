import type React from 'react';
import { lazy, Suspense, useCallback, useState } from 'react';
import { Pressable } from 'react-native';
import { HoverCard, HoverCardPresence, HoverCardTrigger } from '@oxy.so/bloom/hover-card';
import type { ProfileHoverCardProps } from './types';

// The feed only needs anchors. The panel, its single loading state and all
// viewer-specific reads load together once Bloom accepts a hover or focus.
const ProfilePreview = lazy(() => import('./ProfilePreview'));

const CAN_HOVER =
  typeof window !== 'undefined' && window.matchMedia?.('(any-hover: hover)').matches === true;

export function ProfileHoverCard({ username, disable, ...props }: ProfileHoverCardProps) {
  if (!username || disable || !CAN_HOVER) return props.children as React.ReactElement;
  return <ProfileHoverCardLive key={username} username={username} {...props} />;
}

function ProfileHoverCardLive({
  username,
  style,
  children,
  onPress,
}: ProfileHoverCardProps & { username: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <HoverCard groupId={`profile:${username.toLowerCase()}`} open={open} onOpenChange={setOpen}>
      <HoverCardTrigger style={style}>
        {onPress ? (
          // Bloom's ListItem is a sibling overlay. The anchor receives the click
          // here, while the row keeps its existing keyboard and reader target.
          <Pressable accessible={false} focusable={false} onPress={() => onPress()}>
            {children}
          </Pressable>
        ) : (
          children
        )}
      </HoverCardTrigger>
      <HoverCardPresence>
        <Suspense fallback={null}>
          <ProfilePreview username={username} onNavigate={close} />
        </Suspense>
      </HoverCardPresence>
    </HoverCard>
  );
}
