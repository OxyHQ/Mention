import type {
  RegisterTipWalletRequest,
  StartTipRequest,
  TipCheckout,
  TipSettings,
  TipSummary,
} from '@mention/shared-types/tips';
import { authenticatedClient, publicClient } from '@/utils/api';

/**
 * FairCoin tips (docs/tips.md). The signed-in person's own setting and tips go through the authenticated
 * client; whether a profile or a post's menu shows the Tip action is public, like the profile.
 */
export const tipService = {
  async settings(): Promise<TipSettings> {
    return (await authenticatedClient.get<TipSettings>('/tips/settings')).data;
  },
  /** Take tips (the default) or stop. Needs no wallet. */
  async setAcceptTips(acceptTips: boolean): Promise<TipSettings> {
    return (await authenticatedClient.patch<TipSettings>('/tips/settings', { acceptTips })).data;
  },
  /** Register the PUBLIC key of a wallet this device made (no secret is ever sent). */
  async registerWallet(
    request: RegisterTipWalletRequest,
  ): Promise<{ registeredWalletKey: string }> {
    return (
      await authenticatedClient.post<{ registeredWalletKey: string }>('/tips/wallet', request)
    ).data;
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
