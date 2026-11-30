import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { FollowButton } from '@/components/FollowButton';

import { FollowButton as BloomFollowButton } from '@oxy.so/bloom/media-header';
import { feedService, type ExternalActorResolution } from '@/services/feedService';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('ExternalActorFollow');

type ExternalActorFollowButtonProps =
  /** The cross-network actor resolved by `GET /federation/resolve`. */
  | { actor: ExternalActorResolution; resolveActor?: never }
  /**
   * A person only listed by their network (a post's likers), whom nobody has
   * resolved: that happens when their follow is pressed, and not before.
   */
  | {
      actor?: never;
      resolveActor: () => Promise<ExternalActorResolution | null>;
    };

/**
 * The follow control of a cross-network (Mastodon / Bluesky) actor's row, which
 * renders inline among the normal people results.
 *
 * A resolved actor is in one of two identity states, and each needs a different
 * follow path:
 *
 *  - **Already minted in Oxy** (`oxyUserId`) — the row follows through the app's
 *    canonical {@link FollowButton}, so it shares the follow store with every
 *    other surface (an account followed elsewhere already reads "Following") and
 *    writes the Oxy graph edge the feeds are built on. The external network is
 *    bridged from the event handler — `POST /federation/follow` / `/unfollow`,
 *    the same bridge `useFederatedFollowSync` performs on the profile screen.
 *  - **Not an Oxy user yet** — a handle nobody here has ever resolved has no Oxy
 *    id to follow, so the follow goes straight to `POST /federation/follow`,
 *    keyed on the actor's canonical protocol id (an ActivityPub actor URI or an
 *    atproto DID). A locked remote account accepts it as a pending REQUEST, which
 *    the button reflects.
 */
export function ExternalActorFollowButton({ actor, resolveActor }: ExternalActorFollowButtonProps) {
  const { t } = useTranslation();
  const { canUsePrivateApi } = useAuth();

  const [following, setFollowing] = useState(actor?.followed ?? false);
  const [submitting, setSubmitting] = useState(false);
  // The remote account is locked: the follow was accepted as a REQUEST awaiting
  // the actor's approval (`pending: true` from `POST /federation/follow`).
  const [requested, setRequested] = useState(false);

  const externalId = actor?.externalId;

  /** Mirror an Oxy follow/unfollow onto the actor's own network. */
  const bridgeToNetwork = useCallback(
    (isFollowing: boolean) => {
      if (!externalId) return;
      const bridged = isFollowing
        ? feedService.followFederatedActor(externalId)
        : feedService.unfollowFederatedActor(externalId);
      bridged.catch((error: unknown) => {
        // The Oxy edge already flipped optimistically; the bridge failing must not
        // be silent — a dropped Follow means the remote server never learns about
        // it (no posts, no accept).
        logger.warn('Failed to bridge follow to the external network', {
          actorUri: externalId,
          error,
        });
      });
    },
    [externalId],
  );

  const followExternalActor = useCallback(async () => {
    if (submitting || following) return;
    setSubmitting(true);
    try {
      const target = externalId ?? (await resolveActor?.())?.externalId;
      const result = target ? await feedService.followFederatedActor(target) : undefined;
      if (!result?.success) {
        toast(
          t('search.external.followFailed', { defaultValue: 'Could not follow this account' }),
          {
            type: 'error',
          },
        );
        return;
      }
      setFollowing(true);
      setRequested(result.pending);
    } catch (error) {
      logger.warn('Federated follow failed', { actorUri: externalId, error });
      toast(t('search.external.followFailed', { defaultValue: 'Could not follow this account' }), {
        type: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  }, [submitting, following, externalId, resolveActor, t]);

  // Matches every other people row: no follow affordance for a viewer who cannot
  // call private APIs (`FollowButton` renders nothing in that state either).
  if (!canUsePrivateApi) return null;

  if (actor?.oxyUserId) {
    return <FollowButton userId={actor.oxyUserId} size="sm" onFollowChange={bridgeToNetwork} />;
  }

  return (
    <BloomFollowButton
      following={following}
      size="sm"
      onFollowChange={() => void followExternalActor()}
      loading={submitting}
      disabled={following || submitting}
      label={t('search.external.follow', { defaultValue: 'Follow' })}
      followingLabel={
        requested
          ? t('search.external.requested', { defaultValue: 'Requested' })
          : t('search.external.following', { defaultValue: 'Following' })
      }
    />
  );
}
