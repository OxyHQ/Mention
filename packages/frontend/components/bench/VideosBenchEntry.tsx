/**
 * The Videos bench (`EXPO_PUBLIC_BLOOM_FIXTURE=videos`): the app opens on its Videos tab, once the
 * router and the (signed-out) session are ready, so a cold launch lands on the reels with no tap.
 * The tab then reads its seeded feed (`videosFixture`), and the follow store its authors' follows
 * (`BENCH_FOLLOWS`), so the reels' follow buttons are known with no status read.
 */
import { useEffect, useRef } from 'react';
import { useRootNavigationState, useRouter } from 'expo-router';
import { useAuth, useSeedFollowStatuses } from '@oxy.so/services/ui/client';
import { benchMark } from '@/lib/bench';
import { BENCH_FOLLOWS } from './videosFixture';

export function VideosBenchEntry() {
  const router = useRouter();
  const ready = Boolean(useRootNavigationState()?.key);
  const { isAuthResolved } = useAuth();
  const opened = useRef(false);
  const seedFollows = useSeedFollowStatuses();
  useEffect(() => {
    seedFollows(BENCH_FOLLOWS);
  }, [seedFollows]);
  useEffect(() => {
    if (!ready || !isAuthResolved || opened.current) return;
    opened.current = true;
    benchMark('videos-bench-open');
    router.replace('/videos');
  }, [ready, isAuthResolved, router]);
  return null;
}
