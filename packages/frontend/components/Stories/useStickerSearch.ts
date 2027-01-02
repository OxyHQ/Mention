import { useEffect, useState } from 'react';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';

/** Picker results are short-lived and scoped to a sheet and reader. Stop
 * slower requests from ever replacing the next query, even on A → B → A. */
export function useStickerSearch<T>(
  term: string,
  search: (query: string, signal: AbortSignal) => Promise<T[]>,
  lifetime: AbortSignal | undefined,
  minimum = 0,
  delay = 300,
) {
  const { capture } = usePublicationContinuation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    term: string;
    rows: T[];
    failed: boolean;
    attempt: number;
  }>();
  const enabled = term.length >= minimum;
  useEffect(() => {
    if (!enabled || lifetime?.aborted) return;
    const valid = capture();
    if (!valid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(
      async () => {
        if (!valid() || signal.aborted) return;
        try {
          const rows = await search(term, signal);
          if (valid() && !signal.aborted) setResult({ term, rows, failed: false, attempt });
        } catch {
          if (valid() && !signal.aborted) setResult({ term, rows: [], failed: true, attempt });
        }
      },
      term ? delay : 0,
    );
    const stop = () => {
      clearTimeout(timer);
      controller.abort();
    };
    lifetime?.addEventListener('abort', stop, { once: true });
    return () => {
      lifetime?.removeEventListener('abort', stop);
      stop();
    };
  }, [enabled, search, term, delay, lifetime, capture, attempt]);
  const found =
    enabled && result?.term === term && !lifetime?.aborted && result.attempt === attempt
      ? result
      : undefined;
  return {
    rows: found?.rows ?? [],
    loading: enabled && !found,
    failed: found?.failed,
    retry: () => setAttempt((n) => n + 1),
  };
}
