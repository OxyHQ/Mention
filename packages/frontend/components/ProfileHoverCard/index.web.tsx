import type React from 'react';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { HoverCard, HoverCardTrigger } from '@oxy.so/bloom/hover-card';
import type { ProfileHoverCardProps } from './types';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * A profile preview on hover. Bloom owns WHEN and WHERE it appears (`HoverCard`:
 * the open/close delays, the bridge onto the card, placement, Escape and outside
 * presses, touch pointers ignored) and HOW it looks (`UserHoverCard`); this file
 * only supplies the person — the profile, the follow action and the activity graph.
 */

// A device with no hovering pointer can never open the card (Bloom ignores touch
// pointers), so it gets the bare target instead of a trigger per name and mention.
// `any-hover`, not `ontouchstart`: a touch laptop with a mouse still hovers.
const CAN_HOVER =
  typeof window !== 'undefined' && window.matchMedia?.('(any-hover: hover)').matches === true;

// The open card's content is its own chunk (`./ProfileHoverPreview`), not
// startup JavaScript. A page that can hover asks for it once it is idle, so it
// is normally there before the first card opens; a card opened sooner shows
// its content as soon as the chunk arrives.
const loadPreview = () =>
  import('./ProfileHoverPreview.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.ProfilePreview> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.ProfilePreview>[number]>,
    ) =>
      toElement(
        (m.ProfilePreview as (...args: unknown[]) => ReturnType<typeof m.ProfilePreview>)(props),
      ),
  }));
const ProfilePreview = lazy(loadPreview);
let previewRequested = false;
function requestPreviewWhenIdle(): void {
  if (previewRequested) return;
  previewRequested = true;
  const load = () => {
    loadPreview().catch(() => {
      previewRequested = false;
    });
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(load);
  else setTimeout(load, 1);
}

export function ProfileHoverCard({ username, disable, style, children }: ProfileHoverCardProps) {
  // No handle ⇒ nothing to preview (degraded author): render the target alone.
  if (!username || disable || !CAN_HOVER) {
    return children as React.ReactElement;
  }
  return (
    <ProfileHoverCardLive username={username} style={style}>
      {children}
    </ProfileHoverCardLive>
  );
}

function ProfileHoverCardLive({
  username,
  style,
  children,
}: Pick<ProfileHoverCardProps, 'style' | 'children'> & { username: string }) {
  const [open, setOpen] = useState(false);
  // The content — Bloom's floating panel with its anchor tracking and animation
  // hooks — mounts on the first open and stays for the close animation. A closed
  // panel renders nothing yet still runs those hooks, once per name and mention
  // in a feed that almost never opens a card.
  const [armed, setArmed] = useState(false);
  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (next) setArmed(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  useEffect(requestPreviewWhenIdle, []);

  return (
    <HoverCard open={open} onOpenChange={onOpenChange}>
      <HoverCardTrigger style={style}>{children}</HoverCardTrigger>
      {armed ? (
        <Suspense fallback={null}>
          <ProfilePreview username={username} onNavigate={close} />
        </Suspense>
      ) : null}
    </HoverCard>
  );
}
