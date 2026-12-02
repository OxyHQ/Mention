import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { FollowButton, useFollowAccount } from '@/components/FollowButton';

import { FollowButton as BloomFollowButton } from '@oxy.so/bloom/media-header';
import { feedService, type ExternalActorResolution } from '@/services/feedService';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('ExternalActorFollow');

type ExternalActorFollowButtonProps =
  /** The cross-network actor resolved by `GET /federation/resolve`. */
  | { actor: ExternalActorResolution; resolveActor?: never; onResolved?: never }
  /**
   * A person only listed by their network (a post's likers): nobody has resolved
   * them until their follow is pressed (or they are opened, which then gives
   * `actor`).
   */
  | {
      actor?: ExternalActorResolution;
      resolveActor: () => Promise<ExternalActorResolution | null>;
      onResolved?: (actor: ExternalActorResolution) => void;
    };

/**
 * The follow control of a cross-network (Mastodon / Bluesky) actor's row, which
 * renders inline among the normal people results.
 *
 * Every follow here is the app's canonical one: the Oxy follow edge, which the
 * profile, the following list, the feeds and unfollow all read, with the external
 * network bridged beside it (`POST /federation/follow` / `/unfollow`, the bridge
 * `useFederatedFollowSync` performs on the profile screen).
 *
 *  - An account Oxy holds (`oxyUserId`) is the canonical {@link FollowButton}.
 *  - One nobody has resolved yet has no Oxy id to follow: pressing resolves it
 *    (which creates the account) and then follows it the same way.
 */
export function ExternalActorFollowButton({
  actor,
  resolveActor,
  onResolved,
}: ExternalActorFollowButtonProps) {
  const { t } = useTranslation();
  const { canUsePrivateApi } = useAuth();
  const followAccount = useFollowAccount();

  const [followed, setFollowed] = useState<ExternalActorResolution>();
  const [submitting, setSubmitting] = useState(false);
  const account = followed ?? actor;

  /** Mirror an Oxy follow/unfollow onto the actor's own network. */
  const bridgeToNetwork = useCallback((externalId: string, isFollowing: boolean) => {
    const bridged = isFollowing
      ? feedService.followFederatedActor(externalId)
      : feedService.unfollowFederatedActor(externalId);
    bridged.catch((error: unknown) => {
      // The Oxy edge already flipped; the bridge failing must not be silent — a
      // dropped Follow means the remote server never learns about it (no posts,
      // no accept).
      logger.warn('Failed to bridge follow to the external network', {
        actorUri: externalId,
        error,
      });
    });
  }, []);

  const resolveAndFollow = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const target = resolveActor
        ? await resolveActor()
        : await feedService.resolveExternalActor(actor.handle);
      if (!target?.oxyUserId) throw new Error('No account answers to this person');
      if (!(await followAccount(target.oxyUserId))) return;
      bridgeToNetwork(target.externalId, true);
      setFollowed(target);
      onResolved?.(target);
    } catch (error) {
      logger.warn('Federated follow failed', { error });
      toast(t('search.external.followFailed', { defaultValue: 'Could not follow this account' }), {
        type: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  }, [submitting, resolveActor, actor, followAccount, bridgeToNetwork, onResolved, t]);

  // Matches every other people row: no follow affordance for a viewer who cannot
  // call private APIs (`FollowButton` renders nothing in that state either).
  if (!canUsePrivateApi) return null;

  if (account?.oxyUserId) {
    const { oxyUserId, externalId } = account;
    return (
      <FollowButton
        userId={oxyUserId}
        size="sm"
        onFollowChange={(isFollowing) => bridgeToNetwork(externalId, isFollowing)}
      />
    );
  }

  return (
    <BloomFollowButton
      following={false}
      size="sm"
      onFollowChange={() => void resolveAndFollow()}
      loading={submitting}
      disabled={submitting}
      label={t('search.external.follow', { defaultValue: 'Follow' })}
      followingLabel={t('search.external.following', { defaultValue: 'Following' })}
    />
  );
}
