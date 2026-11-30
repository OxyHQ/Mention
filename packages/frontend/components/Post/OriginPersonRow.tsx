import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PostOriginPerson } from '@mention/shared-types';
import { toast } from '@oxy.so/bloom/toast';
import { logger } from '@oxy.so/core/logger';
import { ProfileCard } from '@/components/ProfileCard';
import { ExternalActorFollowButton } from '@/components/search/ExternalActorFollowButton';
import { type ExternalActorResolution, feedService } from '@/services/feedService';
import { Loading as LLoading, toElement } from '@oxy.so/bloom-language';

interface OriginPersonRowProps {
  person: PostOriginPerson;
  /** The account this person turned out to be, once resolved. The list holds it. */
  actor?: ExternalActorResolution;
  onResolved: (actor: ExternalActorResolution) => void;
  /** Open the profile of the account that opening this person gave. */
  onOpen: (actor: ExternalActorResolution) => void;
}

/**
 * Somebody another network lists on a post and Oxy has never seen: the same row
 * as any person, drawn from what the list said. Their account is created only
 * when the reader opens or follows them, which is when they are resolved.
 *
 * The row holds only what is in flight; the list keys it by the person, so a
 * recycled cell never carries another's state.
 */
export function OriginPersonRow({ person, actor, onResolved, onOpen }: OriginPersonRowProps) {
  const { t } = useTranslation();
  const [opening, setOpening] = useState(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const resolve = useCallback(
    async () => actor ?? (await feedService.resolveExternalActor(person.resolve)),
    [actor, person.resolve],
  );

  const open = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpening(true);
    let found: ExternalActorResolution | null = null;
    try {
      found = await resolve();
    } catch (error) {
      logger.warn('Could not resolve a listed account', { error });
    }
    inFlight.current = false;
    // The list was closed while the account was being looked up.
    if (!mounted.current) return;
    setOpening(false);
    if (found) {
      onResolved(found);
      onOpen(found);
      return;
    }
    toast(t('post.engagement.openFailed', { defaultValue: "Couldn't open this profile" }), {
      type: 'error',
    });
  }, [resolve, onResolved, onOpen, t]);

  return (
    <ProfileCard
      profile={{
        id: person.key,
        username: person.handle,
        name: { displayName: person.displayName },
        avatar: person.avatar,
        isFederated: true,
        instance: person.handle.slice(person.handle.lastIndexOf('@') + 1),
      }}
      onPress={() => void open()}
      accessory={
        opening ? (
          toElement(LLoading().style('inline').size('sm'))
        ) : (
          <ExternalActorFollowButton actor={actor} resolveActor={resolve} onResolved={onResolved} />
        )
      }
    />
  );
}
