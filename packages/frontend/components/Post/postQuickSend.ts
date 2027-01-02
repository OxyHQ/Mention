import { createContext, useContext, useMemo } from 'react';
import type { QuickSendOptions } from '@oxy.so/bloom/engagement-bar';
import type { SharedVideo } from '@/hooks/usePostInAllo';

type Audience = (id: string, label: string, video?: SharedVideo) => QuickSendOptions;
export const PostQuickSend = createContext<Audience | undefined>(undefined);

/** Only this small value reaches the row. No per-row directory, request or session subscription. */
export function usePostQuickSend(
  postId: string | undefined,
  label: string,
  index?: number,
  surface: SharedVideo['surface'] = 'clips',
) {
  const targets = useContext(PostQuickSend);
  return useMemo(
    () =>
      postId
        ? targets?.(postId, label, index === undefined ? undefined : { surface, index })
        : undefined,
    [targets, postId, label, index, surface],
  );
}
