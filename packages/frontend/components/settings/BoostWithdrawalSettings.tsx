import { useLayoutEffect, useRef } from 'react';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { type InfiniteData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toElement } from '@oxy.so/bloom-language/core';
import { BoostControls } from '@/components/Post/Boost/BoostControls.bloom';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { WithdrawableBoostPage } from '@/types/boost';
import { authenticatedClient, isNotFoundError } from '@/utils/api';

const WITHDRAWABLE = '/posts/boost/contributions/withdrawable';

/** Reaches eligible own purchases even if the original post cannot be opened. */
export function BoostWithdrawalSettings() {
  const { user, canUsePrivateApi } = useAuth();
  const { activeSessionId } = useOxy();
  const { t } = useTranslation();
  const client = useQueryClient();
  const viewerId = user?.id;
  const queryKey = viewerQueryKeys.boostWithdrawals(viewerId, activeSessionId);
  const scope = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!viewerId || !canUsePrivateApi || !activeSessionId) return;
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, [viewerId, activeSessionId, canUsePrivateApi]);
  const withdrawals = useInfiniteQuery({
    queryKey,
    enabled: canUsePrivateApi && !!viewerId && !!activeSessionId,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal, pageParam }) => {
      try {
        const { data } = await authenticatedClient.get<WithdrawableBoostPage>(WITHDRAWABLE, {
          params: pageParam ? { cursor: pageParam } : undefined,
          signal,
        });
        return data;
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },
    getNextPageParam: (page) => page?.withdrawalsNextCursor,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  if (!canUsePrivateApi || !withdrawals.data || withdrawals.data.pages.includes(null)) return null;

  return toElement(
    BoostControls({
      title: t('promotion.withdrawalsTitle'),
      withdrawals: withdrawals.data.pages.flatMap((page) => page?.withdrawableContributions ?? []),
      moreWithdrawals: withdrawals.hasNextPage
        ? {
            load: () => void withdrawals.fetchNextPage({ cancelRefetch: false }),
            busy: withdrawals.isFetchingNextPage,
            failed: withdrawals.isFetchNextPageError,
          }
        : undefined,
      getSignal: () => scope.current?.signal,
      onWithdraw: (id) => {
        client.setQueryData<InfiniteData<WithdrawableBoostPage | null>>(queryKey, (current) =>
          current
            ? {
                ...current,
                pages: current.pages.map((page) =>
                  page
                    ? {
                        ...page,
                        withdrawableContributions: page.withdrawableContributions.filter(
                          (contribution) => contribution.id !== id,
                        ),
                      }
                    : null,
                ),
              }
            : current,
        );
      },
    }),
    JSON.stringify([viewerId, activeSessionId]),
  );
}
