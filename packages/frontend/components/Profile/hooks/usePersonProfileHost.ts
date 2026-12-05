import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAskGemie } from '@gemies/sdk/ask/lean';
import type { AccountKind } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { oxyServices } from '@/lib/oxyServices';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import { isKnownAccountCategoryId } from '@/utils/accountCategories';
import { useAccountCategoryLabel } from '@/hooks/useAccountCategoryLabel';
import { canonicalProfileHref } from '../profileRoute';

/** What of the account the web host needs: its handle, name, kind and federation. */
export interface ProfileHostAccount {
  username: string;
  name?: { displayName?: string | null } | null;
  kind?: string | null;
  isFederated?: boolean | null;
  type?: string | null;
}

function displayNameOf(account: ProfileHostAccount): string {
  const named = account.name?.displayName?.trim();
  return named || account.username;
}

/**
 * The web's actions for MentionProfile's `ProfileScreen` (`ProfileWebScreen.bloom`), the ones
 * that need the app's TS services: Ask Alia, share, the settings sheet, the canonical address, and
 * the reader's session for the screen's own reads (`token`, read when the screen draws; the
 * reader's language rides every request as `Accept-Language`, as the API client sends it).
 */
export function usePersonProfileHost() {
  const { t, i18n } = useTranslation();
  const { ask } = useAskGemie();
  const { user } = useAuth();

  const label = useAccountCategoryLabel();

  const askAlia = useCallback(
    (handle: string) => {
      ask(undefined, { text: t('profile.askAlia.prompt', { handle }) });
    },
    [ask, t],
  );

  /** An account category's name in the reader's language; none for an id this build can't name. */
  const categoryLabel = useCallback(
    (id: string): string | undefined => (isKnownAccountCategoryId(id) ? label(id) : undefined),
    [label],
  );

  /** The account's profile on the web (`/@handle`), as shared, copied and named by the "…" menu. */
  const shareUrl = useCallback((username: string) => webUrl(`/@${username}`), []);

  const share = useCallback(
    (account: ProfileHostAccount) => {
      const name = displayNameOf(account);
      void shareLink({
        title: t('profile.share.title', { name, defaultValue: `${name} on Mention` }),
        message: t('profile.share.message', {
          name,
          defaultValue: `Check out ${name}'s profile on Mention!`,
        }),
        url: shareUrl(account.username),
        copiedToast: t('widgetMenu.linkCopied'),
        errorToast: t('widgetMenu.shareFailed'),
      });
    },
    [shareUrl, t],
  );

  const openSettings = useCallback((path: '/settings' | '/settings/edit-profile') => {
    requestSettings(path);
  }, []);

  /**
   * Where a reader on `/@handle` for this account should be, or undefined when already there
   * (undefined, not null: Bloom's `none`).
   */
  const canonical = useCallback(
    (account: ProfileHostAccount, handle: string): string | undefined => {
      const href = canonicalProfileHref({
        routedFamily: 'person',
        account: {
          kind: (account.kind ?? undefined) as AccountKind | undefined,
          isFederated: account.isFederated ?? account.type === 'federated',
        },
        handle,
        resolved: true,
      });
      // A profile path is always a string (`profileBasePath`).
      return typeof href === 'string' ? href : undefined;
    },
    [],
  );

  // The bearer of the reader's Oxy session, as the linked API client sends it, read on every draw
  // so a refreshed token is the next read's; none signed out.
  let token: string | undefined;
  if (user?.id) {
    try {
      token = oxyServices.http.getAccessToken() || undefined;
    } catch {
      token = undefined;
    }
  }

  return {
    askAlia,
    categoryLabel,
    share,
    shareUrl,
    openSettings,
    canonical,
    token,
    language: i18n.language ?? '',
  };
}
