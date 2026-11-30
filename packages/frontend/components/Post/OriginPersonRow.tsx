import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PostOriginPerson } from '@mention/shared-types';
import { Loading } from '@oxy.so/bloom/loading';
import { toast } from '@oxy.so/bloom/toast';
import { logger } from '@oxy.so/core/logger';
import { ProfileCard } from '@/components/ProfileCard';
import { ExternalActorFollowButton } from '@/components/search/ExternalActorFollowButton';
import { type ExternalActorResolution, feedService } from '@/services/feedService';

interface OriginPersonRowProps {
  person: PostOriginPerson;
  /** Open the profile of the account that opening this person gave. */
  onOpen: (actor: ExternalActorResolution) => void;
}

/**
 * Somebody another network lists on a post and Oxy has never seen: the same row
 * as any person, drawn from what the list said. Their account is created only
 * when the reader opens or follows them, which is when they are resolved.
 */
export function OriginPersonRow({ person, onOpen }: OriginPersonRowProps) {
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
    () => feedService.resolveExternalActor(person.resolve),
    [person.resolve],
  );

  const open = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpening(true);
    let actor: ExternalActorResolution | null = null;
    try {
      actor = await resolve();
    } catch (error) {
      logger.warn('Could not resolve a listed account', { error });
    }
    inFlight.current = false;
    // The list was closed while the account was being looked up.
    if (!mounted.current) return;
    setOpening(false);
    if (actor) {
      onOpen(actor);
      return;
    }
    toast(t('post.engagement.openFailed', { defaultValue: "Couldn't open this profile" }), {
      type: 'error',
    });
  }, [resolve, onOpen, t]);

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
          <Loading variant="inline" size="sm" style={{ flex: undefined }} />
        ) : (
          <ExternalActorFollowButton resolveActor={resolve} />
        )
      }
    />
  );
}
