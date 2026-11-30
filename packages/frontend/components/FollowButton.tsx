import { type ComponentProps, useCallback } from 'react';
import type { BulkFollowResult, BulkUnfollowResult } from '@oxy.so/core';
import { FollowButton as OxyFollowButton, useAuth, useFollow } from '@oxy.so/services/ui/client';
import { currentAccountId } from '@/lib/accountScope';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';

const NO_ACCOUNTS: string[] = [];

/**
 * Follow an account as {@link FollowButton} does, for a control that only learns
 * which account when it is pressed: the Oxy follow edge, the SDK's follow store
 * every button reads, and Mention's feed evidence. Follow only (an account already
 * followed stays so). Answers `false`, having done nothing, when the reader has
 * switched accounts since the control was drawn; throws when Oxy refuses.
 */
export function useFollowAccount(): (userId: string) => Promise<boolean> {
  const { oxyServices, user } = useAuth();
  const { setFollowStatusForUser } = useFollow(NO_ACCOUNTS);
  const viewerId = user?.id;
  return useCallback(
    async (userId: string) => {
      if (!viewerId || currentAccountId() !== viewerId) return false;
      await oxyServices.follows.follow(userId);
      notifyFeedRankingChanged(viewerId);
      // A late success never writes into the newly selected account.
      if (currentAccountId() !== viewerId) return false;
      setFollowStatusForUser(userId, true);
      return true;
    },
    [oxyServices, setFollowStatusForUser, viewerId],
  );
}

/** Keep Mention's feed evidence in step with accepted SDK graph mutations. */
export function FollowButton(props: ComponentProps<typeof OxyFollowButton>) {
  const { user } = useAuth();
  const viewerId = user?.id;
  const isCurrentViewer = () => !!viewerId && currentAccountId() === viewerId;
  const notify = () => {
    // A late success still invalidates its owner, never the newly selected account.
    if (viewerId) notifyFeedRankingChanged(viewerId);
  };

  if (props.userIds) {
    return (
      <OxyFollowButton
        {...props}
        onFollowChange={(following) => {
          if (isCurrentViewer()) props.onFollowChange?.(following);
        }}
        onBulkFollow={(result: BulkFollowResult) => {
          if (result.followedCount > 0) notify();
          if (isCurrentViewer()) props.onBulkFollow?.(result);
        }}
        onBulkUnfollow={(result: BulkUnfollowResult) => {
          if (result.unfollowedCount > 0) notify();
          if (isCurrentViewer()) props.onBulkUnfollow?.(result);
        }}
      />
    );
  }

  return (
    <OxyFollowButton
      {...props}
      onFollowChange={(following) => {
        // The SDK invokes this only after a successful single-user mutation.
        notify();
        if (isCurrentViewer()) props.onFollowChange?.(following);
      }}
    />
  );
}
