import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { logger } from '@oxy.so/core/logger';
import type { QuickRecipient, QuickSendOptions } from '@oxy.so/bloom/engagement-bar';
import { PostQuickSend } from '@/components/Post/postQuickSend';
import { usePostInAllo, type SharedVideo } from '@/hooks/usePostInAllo';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { useSupervisionState } from '@/hooks/useSupervisionState';
import { validAlloId } from '@/lib/alloLinks';

/**
 * One directory for the whole tree, including the sheet host. The SDK owns the
 * following cache. Keep the last chosen destinations only in this session and
 * rank them within the current answer, never across viewers or after unfollow.
 */
export function PostSendProvider({ children }: { children: ReactNode }) {
  const { user, oxyServices, canUsePrivateApi, isAuthenticated } = useAuth();
  const { ready, isError, supervised } = useSupervisionState();
  const viewer =
    isAuthenticated && canUsePrivateApi && ready && !isError && !supervised ? user?.id : undefined;
  const open = usePostInAllo();
  const { capture } = usePublicationContinuation();
  const session = useMemo(() => (viewer ? { viewer } : undefined), [viewer]);
  const order = useRef<string[]>([]);
  const active = useRef<typeof session>(undefined);
  useLayoutEffect(() => {
    order.current = [];
    active.current = session;
    return () => {
      active.current = undefined;
    };
  }, [session]);

  const audience = useMemo(() => {
    if (!session) return undefined;
    const { viewer } = session;
    return (post: string, label: string, video?: SharedVideo): QuickSendOptions => ({
      label,
      contextKey: JSON.stringify([viewer, post, video]),
      suggestions: async (signal) => {
        const current = capture();
        if (signal.aborted || active.current !== session || !current) return [];
        const { following } = await oxyServices.follows.following(viewer, { limit: 30 });
        if (signal.aborted || active.current !== session || !current()) return [];

        const people = new Map<string, QuickRecipient>();
        for (const account of following) {
          // Allo routes local Oxy accounts of every kind, never remote actors.
          const { id, type, isFederated } = account;
          if (
            !id ||
            id === viewer ||
            !validAlloId(id) ||
            isFederated ||
            (type != null && type !== 'local') ||
            people.has(id)
          )
            continue;
          const name = account.name?.displayName?.trim() || account.username?.trim();
          if (!name) continue;
          people.set(id, {
            id,
            name,
            picture: account.avatar || undefined,
            onSend: () => {
              // Bloom closes the tray (aborting the read) before invoking the
              // selected person. At handoff recheck the actual reader and epoch.
              if (active.current !== session || !current()) return;
              open(post, video, id);
              order.current = [id, ...order.current.filter((previous) => previous !== id)].slice(
                0,
                4,
              );
            },
          });
        }
        const selected: QuickRecipient[] = [];
        for (const id of order.current) {
          const person = people.get(id);
          if (person) selected.push(person);
          people.delete(id);
        }
        return [...selected, ...people.values()];
      },
      onError: () => logger.warn('Could not open a suggested Allo conversation'),
    });
  }, [capture, oxyServices, session, open]);

  return <PostQuickSend.Provider value={audience}>{children}</PostQuickSend.Provider>;
}
