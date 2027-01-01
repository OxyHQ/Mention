import { createContext, useContext, useMemo } from 'react';
import type { QuickSendOptions } from '@oxy.so/bloom/engagement-bar';

type Audience = (id: string, label: string, index?: number) => QuickSendOptions;
export const PostQuickSend = createContext<Audience | undefined>(undefined);

/** Only this small value reaches the row. No per-row directory, request or session subscription. */
export function usePostQuickSend(postId: string | undefined, label: string, clipIndex?: number) {
  const targets = useContext(PostQuickSend);
  return useMemo(
    () => (postId ? targets?.(postId, label, clipIndex) : undefined),
    [targets, postId, label, clipIndex],
  );
}
