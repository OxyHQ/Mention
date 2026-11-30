/**
 * The Videos bench (`EXPO_PUBLIC_BLOOM_FIXTURE=videos`): the app opens on its Videos tab, once the
 * router and the (signed-out) session are ready, so a cold launch lands on the reels with no tap.
 * The tab then reads its seeded feed (`videosFixture`).
 */
import { useEffect, useRef } from 'react';
import { useRootNavigationState, useRouter } from 'expo-router';
import { useAuth } from '@oxy.so/services/ui/client';
import { benchMark } from '@/lib/bench';

export function VideosBenchEntry() {
  const router = useRouter();
  const ready = Boolean(useRootNavigationState()?.key);
  const { isAuthResolved } = useAuth();
  const opened = useRef(false);
  useEffect(() => {
    if (!ready || !isAuthResolved || opened.current) return;
    opened.current = true;
    benchMark('videos-bench-open');
    router.replace('/videos');
  }, [ready, isAuthResolved, router]);
  return null;
}
