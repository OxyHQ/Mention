import { useEffect, useMemo, useReducer } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { colorViewerForUser } from '@/lib/colorEntitlement';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useMentionPlusFeatures } from './useMentionPlusFeatures';

const GRANT_REFRESH_MS = 15_000;
const DENIED_REFRESH_MS = 60_000;

/** Private, non-persisted capability read. Account/session changes never reuse permission. */
export function useMentionColorViewer() {
  const { user, oxyServices, canUsePrivateApi } = useAuth();
  const userId = user?.id;
  const { activeSessionId } = useOxy();
  const plus = useMentionPlusFeatures();
  const [, refreshAtExpiry] = useReducer((version: number) => version + 1, 0);
  const query = useQuery({
    queryKey: viewerQueryKeys.mentionPersonalization(userId, activeSessionId, canUsePrivateApi),
    enabled: !plus?.enforced && canUsePrivateApi && !!userId && !!activeSessionId,
    queryFn: async () => {
      if (!userId) throw new Error('Personalization subject unavailable');
      const result = await oxyServices.users.me({ cache: false });
      if (result.id !== userId) throw new Error('Personalization subject changed');
      return result;
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) => {
      // Recheck active grants and recover failed reads promptly. A confirmed
      // denial can wait longer for new grants: focus, settings visits and
      // Mention Plus purchases already trigger a fresh read.
      if (state.status !== 'success' || !state.data || state.data.id !== userId) {
        return GRANT_REFRESH_MS;
      }
      return colorViewerForUser(state.data).mentionMono ? GRANT_REFRESH_MS : DENIED_REFRESH_MS;
    },
    refetchOnWindowFocus: 'always',
  });
  // Missing or failed authority never retains a premium selection.
  const subject =
    query.isError || !canUsePrivateApi
      ? { username: canUsePrivateApi ? user?.username : undefined }
      : query.data?.id === user?.id
        ? query.data
        : { username: user?.username };
  const grant =
    subject && 'personalization' in subject ? subject.personalization?.mentionMono : undefined;
  const expiresAt = grant?.allowed && grant.expiresAt ? Date.parse(grant.expiresAt) : NaN;

  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        refreshAtExpiry();
        return;
      }
      // Timers have a signed 32-bit delay limit on web and native runtimes.
      timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const { username, mentionMono: legacyMono } = colorViewerForUser(subject);
  const mentionMono = plus?.enforced ? plus.hasPlus : legacyMono;
  return useMemo(() => ({ username, mentionMono }), [username, mentionMono]);
}
