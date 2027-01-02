import { useEffect, useState } from 'react';
import { API_URL } from '@/config';
import { watchCues, type WatchCue } from './webVtt';

/** Only a chosen sidecar is loaded. Never send account credentials to a media URL. */
async function loadCaptions(url: string, signal: AbortSignal, retry: boolean) {
  const target = new URL(url, API_URL);
  if (target.protocol !== 'https:' || target.username || target.password)
    throw Error('Invalid subtitle URL');
  const response = await fetch(target.toString(), {
    signal,
    credentials: 'omit',
    cache: retry ? 'reload' : 'default',
  });
  if (!response.ok) throw Error('Subtitle unavailable');
  return watchCues(await response.text());
}

/** Both consumers key their reader by the selected URL. Closing or changing
 * tracks cancels the old request and cannot reveal its text over a new video. */
export function useWatchCues(url: string) {
  const [cues, setCues] = useState<WatchCue[] | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void loadCaptions(url, controller.signal, attempt > 0)
      .then((rows) => {
        if (!controller.signal.aborted) setCues(rows);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCues(null);
      });
    return () => controller.abort();
  }, [url, attempt]);
  function retry() {
    setCues(undefined);
    setAttempt((n) => n + 1);
  }
  return { cues, retry };
}
