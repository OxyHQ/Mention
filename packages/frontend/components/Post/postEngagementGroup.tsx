import { lazy, Suspense, type ErrorInfo } from 'react';
import type { AppShellPanelDefinition } from '@oxy.so/bloom/app-shell';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { PostEngagementProvider } from './PostEngagementProvider';
import { LazyVideoReplies } from '@/components/videos/LazyVideoReplies.bloom';
import type { PostEngagementPanel } from './postEngagementPanels';
import { loadPostInsightsSheet } from '@/components/insights/loadInsightsScreens';
import { toElement } from '@oxy.so/bloom-language/core';

const EngagementList = lazy(() =>
  import('./EngagementList.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.EngagementList> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.EngagementList>[number]>,
    ) =>
      toElement(
        (m.EngagementList as (...args: unknown[]) => ReturnType<typeof m.EngagementList>)(props),
      ),
  })),
);
const PostInsightsSheet = lazy(loadPostInsightsSheet);

/** The outer descriptor keeps the workspace's sizing/order; its children own their screens. */
export function postEngagementGroup(
  host: AppShellPanelDefinition,
  engagement: PostEngagementPanel | undefined,
  close: () => void,
  dismissFloating: () => void,
  onExitComplete: () => void,
  label: string,
  onError: (error: Error, info: ErrorInfo) => void,
  documentWhenAlone = false,
  videoRoute = false,
): AppShellPanelDefinition {
  const { content, navigation, bottomBar, headerActions, scroll, errorBoundary, ...group } = host;
  const destination =
    videoRoute && engagement?.destination.route !== '/videos' ? undefined : engagement?.destination;
  const videoReplies = destination?.kind === 'replies' || (videoRoute && !!destination);
  // Authored chrome budget: the anonymous sign-in footer needs more room than a reply composer.
  const mainMinimumHeight = bottomBar ? 368 : 224;
  return {
    ...group,
    resizable: videoReplies ? false : group.resizable,
    testID: host.testID ?? `mention-shell-panels-${host.id}`,
    group: {
      mode: 'split',
      axis: videoReplies ? 'horizontal' : 'vertical',
      flow: 'bounded',
      singlePanelFlow: documentWhenAlone ? 'document' : undefined,
      appearance: 'separated',
      panels: [
        {
          id: host.id,
          role: host.role,
          testID: `mention-shell-panels-${host.id}-content`,
          content: navigation ? (
            content
          ) : (
            <PostEngagementProvider>{content}</PostEngagementProvider>
          ),
          // Navigable hosts place the engagement provider inside their router
          // so panel-local navigation, rather than the global route, owns it.
          navigation,
          bottomBar,
          headerActions,
          scroll,
          errorBoundary,
          keepMounted: host.keepMounted,
          appearance: host.appearance,
          colorPreset: host.colorPreset,
          span: videoReplies ? 620 : 1,
          minWidth: videoReplies ? 300 : undefined,
          minHeight: mainMinimumHeight,
          resizable: !videoReplies,
        },
        {
          id: `${host.id}:engagement`,
          role: 'inspector',
          testID: `mention-shell-panels-${host.id}-engagement`,
          visible: !!destination && (engagement?.isOpen ?? false),
          onExitComplete,
          span: videoReplies ? 350 : 1,
          minWidth: videoReplies ? 280 : undefined,
          minHeight: videoReplies ? 224 : 128,
          resizeMaxHeight: videoReplies ? undefined : 'content',
          resizable: !videoReplies,
          errorBoundary: { onError },
          floating: {
            below: videoReplies ? 990 : 'md',
            whenConstrained: true,
            open: (engagement?.isOpen ?? false) && (engagement?.floatingOpen ?? true),
            onOpenChange: (isOpen) => {
              if (!isOpen) {
                if (videoRoute) close();
                else dismissFloating();
              }
            },
            placement: 'bottom',
            label,
          },
          content: destination ? (
            <Suspense fallback={<ListSkeleton count={4} />}>
              {destination.kind === 'replies' ? (
                toElement(
                  LazyVideoReplies({
                    props: {
                      postId: destination.postId,
                      onNavigate: destination.navigate,
                      focusComposerNonce: engagement?.focusComposerNonce,
                      draft: engagement?.replyDraft,
                      onClose: close,
                    },
                  }),
                  `replies:${destination.postId}`,
                )
              ) : destination.kind === 'insights' ? (
                <PostInsightsSheet
                  key={`insights:${destination.postId}`}
                  postId={destination.postId}
                  onClose={close}
                />
              ) : (
                <EngagementList
                  key={`${destination.postId}:${destination.kind}`}
                  postId={destination.postId}
                  type={destination.kind}
                  onClose={close}
                  onNavigate={destination.navigate}
                />
              )}
            </Suspense>
          ) : null,
        },
      ],
    },
  };
}
