import type {
  StartTipRequest,
  TipAccountLink,
  TipCheckout,
  TipSettings,
  TipSummary,
} from '@mention/shared-types/tips';
import { authenticatedClient, publicClient } from '@/utils/api';

/**
 * FairCoin tips (docs/tips.md). The signed-in person's own opt-in and tips go through the authenticated
 * client; whether a profile shows the Tip action is public, like the profile.
 */
export const tipService = {
  async settings(): Promise<TipSettings> {
    return (await authenticatedClient.get<TipSettings>('/tips/settings')).data;
  },
  /** Peable's own page, where the creator confirms their wallet. */
  async link(): Promise<TipAccountLink> {
    return (await authenticatedClient.post<TipAccountLink>('/tips/settings/link')).data;
  },
  /** Read the account (and any tip still waiting) from Peable now. */
  async sync(): Promise<TipSettings> {
    return (await authenticatedClient.post<TipSettings>('/tips/settings/sync')).data;
  },
  async setEnabled(enabled: boolean): Promise<TipSettings> {
    return (await authenticatedClient.patch<TipSettings>('/tips/settings', { enabled })).data;
  },
  async start(request: StartTipRequest): Promise<TipCheckout> {
    return (await authenticatedClient.post<TipCheckout>('/tips', request)).data;
  },
  async get(tipId: string): Promise<TipSummary> {
    return (await authenticatedClient.get<TipSummary>(`/tips/${encodeURIComponent(tipId)}`)).data;
  },
  async tipsEnabled(accountId: string, signal?: AbortSignal): Promise<boolean> {
    const { data } = await publicClient.get<{ tipsEnabled: boolean }>(
      `/tips/creators/${encodeURIComponent(accountId)}`,
      { signal },
    );
    return data.tipsEnabled === true;
  },
};
