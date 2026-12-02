import { View } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { logger } from '@oxy.so/core/logger';
import { useBloomTheme } from '@oxy.so/bloom/theme';
import { useAppearanceStore } from '@/stores/appearanceStore';
import { usePostsStore } from '@/stores/postsStore';
import { useEntityFollowStore } from '@/stores/entityFollowStore';
import { useExternalEmbedsStore } from '@/stores/externalEmbedsStore';
import { useLiveRoomsStore } from '@/stores/liveRoomsStore';
import { useTrendsStore } from '@/stores/trendsStore';
import { clearFeedScrollOffsets } from '@/stores/feedScrollStore';
import { resetEngagementInvalidation } from '@/stores/engagementInvalidation';
import { resetSafetyInvalidation } from '@/stores/safetyInvalidation';
import { noteReaderLanguages } from '@/stores/readerLanguageInvalidation';
import { setFeedViewerRequestScope } from '@/services/feedService';
import { searchService } from '@/services/searchService';
import { socketService } from '@/services/socketService';
import { markLocalAction, wasRecent } from '@/services/echoGuard';
import { liveRoomRuntimeController } from '@/context/LiveRoomContext';
import { claimViewerCache } from '@/db';
import { getLiveRoomId, setLivePresence } from '@/stores/livePresenceStore';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { AccountSwitchReset } from '../AccountSwitchReset.bloom';
import { useDraftManager, type ComposeDraftRefs } from '@/hooks/useDraftManager';
import { createVariantsState } from '@/utils/composeVariants';

const mockLocale: { language: string | undefined } = { language: 'en-US' };
let mockUser: { id: string; languages?: string[] } | null = { id: 'viewer-a' };
let mockIsAuthResolved = true;
let mockPersistedViewerId: string | null = 'viewer-a';
const mockQueryClientClear = jest.fn();
const mockResetAppearance = jest.fn();
const mockResetTheme = jest.fn();
const mockResetPosts = jest.fn();
const mockResetEntityFollows = jest.fn();
const mockResetExternalEmbeds = jest.fn();
const mockResetLiveRooms = jest.fn();
const mockResetTrends = jest.fn();
const mockResetRecommendationFilters = jest.fn();
const mockChildRender = jest.fn();

// Account-switch behavior reads locale state; initialization/storage are tested separately.
jest.mock('@/hooks/useAppLanguage', () => ({
  useAppLanguage: () => mockLocale.language,
}));

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(),
}));

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: jest.fn(),
}));

// The provider reads the account's declared locales through the SDK. Mocked to
// its identity behaviour, like every other SDK boundary in this suite, so the
// barrel (and the crypto polyfill behind it) stays out of the module graph.
jest.mock('@oxy.so/core', () => ({
  getUserLanguages: (user: { languages?: string[] } | null | undefined) => user?.languages ?? [],
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useBloomTheme: jest.fn(),
}));

jest.mock('@/stores/appearanceStore', () => ({
  useAppearanceStore: jest.fn(),
}));

jest.mock('@/stores/postsStore', () => ({
  usePostsStore: {
    getState: jest.fn(),
  },
}));

jest.mock('@/stores/entityFollowStore', () => ({
  useEntityFollowStore: {
    getState: jest.fn(),
  },
}));

jest.mock('@/stores/externalEmbedsStore', () => ({
  useExternalEmbedsStore: {
    getState: jest.fn(),
  },
}));

jest.mock('@/stores/liveRoomsStore', () => ({
  useLiveRoomsStore: {
    getState: jest.fn(),
  },
}));

jest.mock('@/stores/trendsStore', () => ({
  useTrendsStore: {
    getState: jest.fn(),
  },
}));

jest.mock('@/lib/recommendationFilters', () => ({
  resetRecommendationFiltersViewer: (...args: unknown[]) => mockResetRecommendationFilters(...args),
}));

jest.mock('@/stores/feedScrollStore', () => ({
  clearFeedScrollOffsets: jest.fn(),
}));

jest.mock('@/stores/engagementInvalidation', () => ({
  resetEngagementInvalidation: jest.fn(),
}));

jest.mock('@/stores/safetyInvalidation', () => ({
  resetSafetyInvalidation: jest.fn(),
}));

jest.mock('@/stores/readerLanguageInvalidation', () => ({
  noteReaderLanguages: jest.fn(),
  resetReaderLanguageInvalidation: jest.fn(),
}));

jest.mock('@/services/feedService', () => ({
  setFeedViewerRequestScope: jest.fn(),
}));

jest.mock('@/services/searchService', () => ({
  searchService: {
    clearSearchHistory: jest.fn(() => Promise.resolve()),
    invalidateSearchHistory: jest.fn(),
  },
}));

jest.mock('@/services/socketService', () => ({
  socketService: { disconnect: jest.fn() },
}));

jest.mock('@/context/LiveRoomContext', () => ({
  liveRoomRuntimeController: { resetViewerState: jest.fn() },
}));

jest.mock('@/db', () => ({
  claimViewerCache: jest.fn(),
}));

const mockUseQueryClient = useQueryClient as jest.Mock;
const mockUseAuth = useAuth as jest.Mock;
const mockUseBloomTheme = useBloomTheme as jest.Mock;
const mockUseAppearanceStore = useAppearanceStore as unknown as jest.Mock;
const mockGetPostsState = usePostsStore.getState as jest.Mock;
const mockGetEntityFollowState = useEntityFollowStore.getState as jest.Mock;
const mockGetExternalEmbedsState = useExternalEmbedsStore.getState as jest.Mock;
const mockGetLiveRoomsState = useLiveRoomsStore.getState as jest.Mock;
const mockGetTrendsState = useTrendsStore.getState as jest.Mock;
const mockSetReaderLanguages = jest.fn();
const mockClearFeedScrollOffsets = clearFeedScrollOffsets as jest.Mock;
const mockResetEngagementInvalidation = resetEngagementInvalidation as jest.Mock;
const mockResetSafetyInvalidation = resetSafetyInvalidation as jest.Mock;
const mockNoteReaderLanguages = noteReaderLanguages as jest.Mock;
const mockSetFeedViewerRequestScope = setFeedViewerRequestScope as jest.Mock;
const mockClearSearchHistory = searchService.clearSearchHistory as jest.Mock;
const mockInvalidateSearchHistory = searchService.invalidateSearchHistory as jest.Mock;
const mockDisconnectSocket = socketService.disconnect as jest.Mock;
const mockResetLiveRoom = liveRoomRuntimeController.resetViewerState as jest.Mock;
const mockClaimViewerCache = claimViewerCache as jest.Mock;

function Probe({ viewerId }: { viewerId: string | null }) {
  mockChildRender(viewerId);
  return null;
}

// Stands in for the boot visual (<AppSplashScreen/>) that the real tree passes
// as `fallback`. Rendered as a host element so "did the gate paint anything?"
// is asserted against the actual output tree, not just a spy.
const BOOT_VISUAL_ID = 'boot-visual';
function BootVisual() {
  return <View testID={BOOT_VISUAL_ID} />;
}

const renderBoundary = () =>
  toElement(
    AccountSwitchReset({
      children: Embed(<Probe viewerId={mockUser?.id ?? null} />),
      fallback: Embed(<BootVisual />),
    }),
  );

/** Is the boot visual present in the rendered output? */
const bootVisualShown = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAllByProps({ testID: BOOT_VISUAL_ID }).length > 0;

describe('AccountSwitchReset identity boundary', () => {
  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    mockLocale.language = 'en-US';
    mockUser = { id: 'viewer-a' };
    mockIsAuthResolved = true;
    mockPersistedViewerId = 'viewer-a';
    jest.clearAllMocks();
    mockUseQueryClient.mockReturnValue({ clear: mockQueryClientClear });
    mockUseAuth.mockImplementation(() => ({
      user: mockUser,
      isAuthResolved: mockIsAuthResolved,
      isAuthenticated: mockIsAuthResolved && mockUser !== null,
    }));
    mockClaimViewerCache.mockImplementation((viewerId: string) => {
      const previousViewerId = mockPersistedViewerId;
      const reset = previousViewerId !== viewerId;
      mockPersistedViewerId = viewerId;
      return { reset, previousViewerId, trusted: true };
    });
    mockUseBloomTheme.mockReturnValue({ resetTheme: mockResetTheme });
    mockUseAppearanceStore.mockImplementation(
      (selector: (state: { resetViewerState: typeof mockResetAppearance }) => unknown) =>
        selector({ resetViewerState: mockResetAppearance }),
    );
    mockGetPostsState.mockReturnValue({ resetViewerState: mockResetPosts });
    mockGetEntityFollowState.mockReturnValue({
      reset: mockResetEntityFollows,
    });
    mockGetExternalEmbedsState.mockReturnValue({
      resetViewerState: mockResetExternalEmbeds,
    });
    mockGetLiveRoomsState.mockReturnValue({
      resetViewerState: mockResetLiveRooms,
    });
    mockGetTrendsState.mockReturnValue({
      resetViewerState: mockResetTrends,
      // The provider also pushes the reader's content languages, which order
      // the trending list server-side.
      setReaderLanguages: mockSetReaderLanguages,
    });
    mockClearSearchHistory.mockResolvedValue(undefined);
  });

  it.each(['success', 'failure'] as const)(
    'keeps the new composer session intact when the old save ends in %s',
    async (outcome) => {
      let finishOld: (id: string) => void = () => {};
      let failOld: (error: Error) => void = () => {};
      const oldSave = new Promise<string>((resolve, reject) => {
        finishOld = resolve;
        failOld = reject;
      });
      let current: ReturnType<typeof useDraftManager> | undefined;
      const makeRefs = (postContent: string): ComposeDraftRefs => ({
        postContent,
        mediaIds: [],
        pollOptions: [],
        pollTitle: '',
        showPollCreator: false,
        location: null,
        sources: [],
        article: null,
        event: null,
        room: null,
        podcast: null,
        job: null,
        threadItems: [],
        mentions: [],
        postingMode: 'thread',
        attachmentOrder: [],
        scheduledAt: null,
        currentDraftId: null,
        variants: createVariantsState('en'),
      });
      const log = jest.spyOn(logger, 'error').mockImplementation(() => {});
      function ComposerProbe({ viewerId }: { viewerId: string }) {
        current = useDraftManager({
          saveDraft: () =>
            viewerId === 'viewer-a' ? oldSave : Promise.reject(new Error('new viewer save failed')),
          queueDeleteDraft: async () => {},
          onDraftLoad: () => {},
        });
        return null;
      }
      const boundary = () =>
        toElement(
          AccountSwitchReset({
            children: Embed(<ComposerProbe viewerId={mockUser?.id ?? ''} />),
            fallback: Embed(<BootVisual />),
          }),
        );
      let renderer!: TestRenderer.ReactTestRenderer;
      act(() => {
        renderer = TestRenderer.create(boundary());
      });
      let pending!: Promise<void>;
      act(() => {
        pending = current!.autoSave(makeRefs('old viewer'));
      });
      mockUser = { id: 'viewer-b' };
      act(() => renderer.update(boundary()));
      act(() => current!.loadDraft({ id: 'new-viewer-draft' }));
      // A successful old save must not clear the new session's error either.
      if (outcome === 'success') {
        await act(async () => current!.autoSave(makeRefs('new viewer')));
        expect(current!.autoSaveError).toBe(true);
      }
      await act(async () => {
        if (outcome === 'success') finishOld('old-viewer-draft');
        else failOld(new Error('old viewer save failed'));
        await pending;
      });
      expect(current!.currentDraftId).toBe('new-viewer-draft');
      expect(current!.autoSaveError).toBe(outcome === 'success');
      act(() => renderer.unmount());
      log.mockRestore();
    },
  );

  it('clears private state and appearance on A → logout before anonymous UI renders', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(mockQueryClientClear).not.toHaveBeenCalled();

    mockUser = null;
    act(() => {
      renderer!.update(renderBoundary());
    });

    expect(mockDisconnectSocket).toHaveBeenCalledTimes(1);
    expect(mockResetLiveRoom).toHaveBeenCalledTimes(1);
    expect(mockQueryClientClear).toHaveBeenCalledTimes(1);
    expect(mockResetPosts).toHaveBeenCalledWith({
      clearCachedData: false,
    });
    expect(mockResetEntityFollows).toHaveBeenCalledTimes(1);
    expect(mockResetExternalEmbeds).toHaveBeenCalledWith('viewer-a');
    expect(mockResetLiveRooms).toHaveBeenCalledTimes(1);
    expect(mockResetTrends).toHaveBeenCalledTimes(1);
    expect(mockResetRecommendationFilters).toHaveBeenCalledWith('viewer-a');
    expect(mockClearFeedScrollOffsets).toHaveBeenCalledTimes(1);
    expect(mockResetEngagementInvalidation).toHaveBeenCalledTimes(1);
    expect(mockResetSafetyInvalidation).toHaveBeenCalledTimes(1);
    expect(mockResetAppearance).toHaveBeenCalledTimes(1);
    expect(mockResetTheme).toHaveBeenCalledTimes(1);
    expect(mockClearSearchHistory).toHaveBeenCalledWith('viewer-a');

    const clearOrder = mockQueryClientClear.mock.invocationCallOrder[0];
    const anonymousRenderOrder = mockChildRender.mock.invocationCallOrder.at(-1);
    expect(clearOrder).toBeLessThan(anonymousRenderOrder!);

    act(() => {
      renderer!.unmount();
    });
  });

  it('invalidates guest callbacks without clearing guest history when signing in', () => {
    mockUser = null;
    mockPersistedViewerId = 'anon';
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    mockInvalidateSearchHistory.mockClear();
    mockClearSearchHistory.mockClear();
    mockUser = { id: 'viewer-b' };
    act(() => {
      renderer.update(renderBoundary());
    });
    expect(mockInvalidateSearchHistory).toHaveBeenCalledTimes(1);
    expect(mockInvalidateSearchHistory).toHaveBeenCalledWith();
    expect(mockClearSearchHistory).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('invalidates guest callbacks when authentication becomes unresolved', () => {
    mockUser = null;
    mockPersistedViewerId = 'anon';
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    mockInvalidateSearchHistory.mockClear();
    mockIsAuthResolved = false;
    act(() => renderer.update(renderBoundary()));
    expect(mockInvalidateSearchHistory).toHaveBeenCalledWith();
    expect(mockClearSearchHistory).not.toHaveBeenCalled();
    expect(bootVisualShown(renderer)).toBe(true);
    act(() => renderer.unmount());
  });

  it('reports a failed history deletion without blocking the next viewer', async () => {
    const warning = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const error = new Error('storage unavailable');
    mockClearSearchHistory.mockRejectedValueOnce(error);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    mockUser = { id: 'viewer-b' };
    await act(async () => {
      renderer.update(renderBoundary());
      await Promise.resolve();
    });
    expect(warning).toHaveBeenCalledWith('Failed to clear search history after account change', {
      error,
    });
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-b');
    warning.mockRestore();
    act(() => renderer.unmount());
  });

  it('does not suppress B events because of a recent action by A', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    markLocalAction('shared-post', 'save');
    expect(wasRecent('shared-post', 'save')).toBe(true);
    mockUser = { id: 'viewer-b' };
    act(() => {
      renderer.update(renderBoundary());
    });
    expect(wasRecent('shared-post', 'save')).toBe(false);
    markLocalAction('shared-post', 'save');
    act(() => {
      renderer.update(renderBoundary());
    });
    expect(wasRecent('shared-post', 'save')).toBe(true);
    mockUser = { id: 'viewer-a' };
    act(() => {
      renderer.update(renderBoundary());
    });
    expect(wasRecent('shared-post', 'save')).toBe(false);
    act(() => renderer.unmount());
  });

  it('does not reuse A state when B is selected directly', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    // Viewer A's live-presence snapshot.
    setLivePresence([{ userId: 'live-host', roomId: 'room-a' }]);
    expect(getLiveRoomId('live-host')).toBe('room-a');

    mockUser = { id: 'viewer-b' };
    act(() => {
      renderer!.update(renderBoundary());
    });

    expect(mockQueryClientClear).toHaveBeenCalledTimes(1);
    expect(mockResetPosts).toHaveBeenCalledTimes(1);
    expect(getLiveRoomId('live-host')).toBeUndefined();
    expect(mockSetFeedViewerRequestScope).toHaveBeenLastCalledWith('viewer-b');
    expect(mockDisconnectSocket).toHaveBeenCalledTimes(1);

    const clearOrder = mockQueryClientClear.mock.invocationCallOrder[0];
    const viewerBRenderCall = mockChildRender.mock.calls.findIndex(
      ([viewerId]) => viewerId === 'viewer-b',
    );
    expect(viewerBRenderCall).toBeGreaterThanOrEqual(0);
    expect(clearOrder).toBeLessThan(mockChildRender.mock.invocationCallOrder[viewerBRenderCall]);

    act(() => {
      renderer!.unmount();
    });
  });

  it('clears at both A → logout and anonymous → B boundaries', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    markLocalAction('logout-post', 'save');
    mockUser = null;
    act(() => {
      renderer!.update(renderBoundary());
    });
    expect(wasRecent('logout-post', 'save')).toBe(false);

    markLocalAction('guest-post', 'save');
    mockUser = { id: 'viewer-b' };
    act(() => {
      renderer!.update(renderBoundary());
    });
    expect(wasRecent('guest-post', 'save')).toBe(false);

    expect(mockQueryClientClear).toHaveBeenCalledTimes(2);
    expect(mockResetAppearance).toHaveBeenCalledTimes(2);
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-b');

    act(() => {
      renderer!.unmount();
    });
  });

  it('does not render or claim cache while auth restoration is unresolved', () => {
    mockIsAuthResolved = false;
    mockUser = null;

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(mockClaimViewerCache).not.toHaveBeenCalled();
    expect(mockChildRender).not.toHaveBeenCalled();

    mockIsAuthResolved = true;
    mockUser = { id: 'viewer-a' };
    act(() => {
      renderer!.update(renderBoundary());
    });

    expect(mockClaimViewerCache).toHaveBeenCalledWith('viewer-a');
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-a');

    act(() => {
      renderer!.unmount();
    });
  });

  it('disconnects and cancels A immediately when an established auth session becomes unresolved', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    mockIsAuthResolved = false;
    mockUser = null;
    act(() => {
      renderer!.update(renderBoundary());
    });

    expect(mockDisconnectSocket).toHaveBeenCalledTimes(1);
    expect(mockQueryClientClear).toHaveBeenCalledTimes(1);
    expect(mockResetPosts).toHaveBeenCalledWith({
      clearCachedData: true,
    });
    expect(mockChildRender).toHaveBeenCalledTimes(1);

    act(() => {
      renderer!.unmount();
    });
  });

  it('wipes an A-owned cold cache before the first B render', () => {
    mockPersistedViewerId = 'viewer-a';
    mockUser = { id: 'viewer-b' };

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(mockQueryClientClear).toHaveBeenCalledTimes(1);
    expect(mockResetPosts).toHaveBeenCalledWith({
      clearCachedData: false,
    });
    const clearOrder = mockQueryClientClear.mock.invocationCallOrder[0];
    const firstBRenderOrder = mockChildRender.mock.invocationCallOrder[0];
    expect(clearOrder).toBeLessThan(firstBRenderOrder);

    act(() => {
      renderer!.unmount();
    });
  });

  /*
   * This gate sits ABOVE the root layout's own splash branch, so whatever it
   * renders while closed IS the entire screen. Returning nothing here is what
   * produced the multi-second blank boot: on a returning viewer whose warm
   * access token has expired the device-secret mint is a real network
   * round-trip, and `isAuthResolved` stays false for its whole duration. These
   * cover the boot visual across every reason the gate stays closed, while the
   * suite above keeps proving descendants stay unmounted.
   */
  it('renders the boot visual instead of nothing while auth restoration is unresolved', () => {
    mockIsAuthResolved = false;
    mockUser = null;

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    // Something is on screen...
    expect(renderer!.toJSON()).not.toBeNull();
    expect(bootVisualShown(renderer!)).toBe(true);
    // ...but it is emphatically NOT the app: descendants stay unmounted, so the
    // route tree cannot render and no (auth)↔(app) swap can run yet.
    expect(mockChildRender).not.toHaveBeenCalled();
    expect(mockClaimViewerCache).not.toHaveBeenCalled();

    mockIsAuthResolved = true;
    mockUser = { id: 'viewer-a' };
    act(() => {
      renderer!.update(renderBoundary());
    });

    // Once resolved the app takes over and the boot visual is gone.
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-a');
    expect(bootVisualShown(renderer!)).toBe(false);

    act(() => {
      renderer!.unmount();
    });
  });

  it('renders the boot visual instead of nothing while the persisted cache is untrusted', () => {
    mockClaimViewerCache.mockReturnValue({
      reset: true,
      previousViewerId: 'viewer-a',
      trusted: false,
    });
    mockUser = { id: 'viewer-b' };

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(renderer!.toJSON()).not.toBeNull();
    expect(bootVisualShown(renderer!)).toBe(true);
    expect(mockChildRender).not.toHaveBeenCalled();

    act(() => {
      renderer!.unmount();
    });
  });

  it('keeps descendants gated when the persisted cache cannot be trusted', () => {
    mockClaimViewerCache.mockReturnValue({
      reset: true,
      previousViewerId: 'viewer-a',
      trusted: false,
    });
    mockUser = { id: 'viewer-b' };

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(mockChildRender).not.toHaveBeenCalled();
    expect(mockQueryClientClear).not.toHaveBeenCalled();

    act(() => {
      renderer!.unmount();
    });
  });

  it('closes an open gate when the next viewer cache cannot be trusted', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-a');
    expect(bootVisualShown(renderer!)).toBe(false);

    mockClaimViewerCache.mockReturnValue({
      reset: true,
      previousViewerId: 'viewer-a',
      trusted: false,
    });
    mockUser = { id: 'viewer-b' };
    mockChildRender.mockClear();
    act(() => {
      renderer!.update(renderBoundary());
    });

    expect(mockChildRender).not.toHaveBeenCalledWith('viewer-b');
    expect(bootVisualShown(renderer!)).toBe(true);

    act(() => {
      renderer!.unmount();
    });
  });

  it('keeps descendants gated while a signed-in account has no id yet', () => {
    mockUser = { id: '   ' };
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });

    expect(mockChildRender).not.toHaveBeenCalled();
    expect(mockClaimViewerCache).not.toHaveBeenCalled();
    expect(bootVisualShown(renderer!)).toBe(true);

    act(() => {
      renderer!.unmount();
    });
  });

  it('draws nothing once open when it is given no children', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        toElement(AccountSwitchReset({ fallback: Embed(<BootVisual />) })),
      );
    });

    expect(bootVisualShown(renderer!)).toBe(false);
    expect(renderer!.toJSON()).toBeNull();

    act(() => {
      renderer!.unmount();
    });
  });

  it('reports the languages renditions resolve against, per resolved viewer', () => {
    // Unresolved auth names no viewer, so nothing is reported yet.
    mockIsAuthResolved = false;
    mockUser = null;
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    expect(mockNoteReaderLanguages).not.toHaveBeenCalled();

    // Signed in: the account's languages, in order — not the interface language.
    mockIsAuthResolved = true;
    mockUser = { id: 'viewer-a', languages: ['es-ES', 'en-US', 'ca-ES'] };
    act(() => renderer!.update(renderBoundary()));
    expect(mockNoteReaderLanguages).toHaveBeenLastCalledWith('viewer-a', [
      'es-ES',
      'en-US',
      'ca-ES',
    ]);

    // The same reader reorders them in Oxy.
    mockUser = { id: 'viewer-a', languages: ['ca-ES', 'es-ES', 'en-US'] };
    act(() => renderer!.update(renderBoundary()));
    expect(mockNoteReaderLanguages).toHaveBeenLastCalledWith('viewer-a', [
      'ca-ES',
      'es-ES',
      'en-US',
    ]);

    // Signed out: the interface language, which is all the server has; before it
    // is known, nothing — an empty list the authority ignores.
    mockUser = null;
    act(() => renderer!.update(renderBoundary()));
    expect(mockNoteReaderLanguages).toHaveBeenLastCalledWith('anon', ['en-US']);
    mockLocale.language = undefined;
    act(() => renderer!.update(renderBoundary()));
    expect(mockNoteReaderLanguages).toHaveBeenLastCalledWith('anon', []);

    act(() => renderer!.unmount());
  });

  it('keeps the identity boundary usable before an interface locale is available', () => {
    mockLocale.language = undefined;
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderBoundary());
    });
    expect(mockSetReaderLanguages).toHaveBeenCalledWith(['']);
    expect(mockChildRender).toHaveBeenLastCalledWith('viewer-a');
    act(() => renderer!.unmount());
  });
});
