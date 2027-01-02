import TestRenderer, { act } from 'react-test-renderer';

/**
 * The two ways the camera's "post now" exit can lose or duplicate a capture.
 *
 * Both are ORDERING bugs, both survive a type check and a render, and neither
 * shows up in a screenshot — which is why they are pinned here rather than left
 * to a device pass.
 *
 * ONE. The upload hook's `busy` ends when the UPLOAD ends, not when the post is
 * created. Between those two moments the review's buttons were live again, and a
 * second press went straight through: the upload is cached by URI, so it
 * returned instantly and created a SECOND post from one capture.
 *
 * TWO. An unconfirmed response keeps the capture and asks the reader to check
 * before retrying. A confirmed response can lack a local model if its cache
 * update failed; that is still a publication, not an invitation to resend it.
 *
 * The upload here is the REAL hook against a mocked `assets.upload`, because the
 * gap between the two `busy` flags is the whole bug — mocking the hook would
 * measure the mock.
 */

let capturedProps: Record<string, unknown> = {};
const mockCreatePost = jest.fn();
const mockSelectTab = jest.fn();
let mockSessionEpoch = 1;
let mockViewerId: string | null = 'a';
let mockAuthResolved = true;
let mockPrivatePending = false;
const mockSignIn = jest.fn();
const mockPush = jest.fn();
/** The rendered viewer (`useAuth`) and the signed-in account, moved together as on device. */
function setViewer(id: string | null) {
  mockViewerId = id;
  signInAs(id);
}
const mockToast = jest.fn();
const mockSetPendingShareMedia = jest.fn();
let mockResolveUpload: ((value: unknown) => void) | undefined;

jest.mock('expo-router', () => ({
  useRouter: () => jest.requireMock('expo-router').router,
  router: { push: (...args: unknown[]) => mockPush(...args) },
  useIsFocused: () => true,
}));

jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getSessionEpoch: () => mockSessionEpoch },
    appData: { get: jest.fn().mockResolvedValue(null) },
    assets: {
      upload: jest.fn(
        () =>
          new Promise((resolve) => {
            mockResolveUpload = resolve;
          }),
      ),
    },
  },
}));

jest.mock('@oxy.so/services/ui/client', () => ({
  useOxy: () => ({ sessionClient: null, sessionMode: 'account' }),
  useAuth: () => ({
    user: mockViewerId ? { id: mockViewerId } : null,
    isAuthResolved: mockAuthResolved,
    isPrivateApiPending: mockPrivatePending,
    canUsePrivateApi: !!mockViewerId && !mockPrivatePending && mockAuthResolved,
    signIn: mockSignIn,
    oxyServices: {
      http: { getSessionEpoch: () => mockSessionEpoch },
      session: { userId: 'a', isAuthenticated: true },
    },
  }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));

jest.mock('@/stores/postsStore', () => ({
  usePostsStore: (selector: (state: unknown) => unknown) =>
    selector({ createPost: mockCreatePost }),
}));

// The page's dark surface; no theme provider here, and nothing to measure.
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  BloomColorScope: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@oxy.so/bloom/tab-pager', () => ({
  useTabPager: () => ({ selectTab: mockSelectTab }),
}));

let viewfinderProps: Record<string, unknown> = {};
jest.mock('@/components/Camera/CameraCapture', () => ({
  CameraCapture: (props: Record<string, unknown>) => {
    viewfinderProps = props;
    return null;
  },
}));

jest.mock('@/components/Camera/CaptureReview', () => ({
  CaptureReview: (props: Record<string, unknown>) => {
    capturedProps = props;
    return null;
  },
}));

jest.mock('@/utils/pendingShareMedia', () => ({
  setPendingShareMedia: (...args: unknown[]) => mockSetPendingShareMedia(...args),
}));

import CameraPage from '../camera';
import { signInAs, signOutForTests } from '@/test-support/accountScope';

/**
 * Every mount is torn down, and that is not tidiness: several cases here deliberately leave `createPost` pending,
 * and a renderer left standing keeps that unresolved update in React's act queue
 * — where the NEXT test's synchronous `act` flushes it instead of its own first
 * render, and that test then finds no viewfinder to capture with.
 */
const mounted: TestRenderer.ReactTestRenderer[] = [];

afterEach(signOutForTests);

afterEach(() => {
  act(() => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
});

/** Mounts the page and puts it on the review screen with a capture in hand. */
function mountWithCapture() {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(<CameraPage />);
  });
  // The page starts on the viewfinder; hand it a capture the way the camera does.
  act(() => {
    (viewfinderProps.onCaptured as (c: unknown) => void)({
      uri: 'file:///tmp/shot.jpg',
      kind: 'image',
      mimeType: 'image/jpeg',
    });
  });
  mounted.push(renderer!);
  return renderer!;
}

const settleUpload = async () => {
  // Photo preparation reads the viewer's quality preference before starting the transfer.
  await flushMicrotasks();
  await act(async () => {
    mockResolveUpload?.({ file: { id: 'file_1', contentType: 'image/jpeg' } });
    await Promise.resolve();
  });
};

/** Let every pending continuation run before asserting. */
const flushMicrotasks = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

/**
 * Press "post" and let the whole exit run to a stop.
 *
 * The press cannot be awaited directly: `finishCapture` awaits the upload, and the
 * mocked `assets.upload` only settles when this helper says so — which is the
 * point, since the window between the two awaits is where the duplicate-post bug
 * lived.
 */
const pressPublishAndSettle = async () => {
  act(() => {
    void (capturedProps.onPublish as () => Promise<void>)();
  });
  await settleUpload();
  await flushMicrotasks();
};

beforeEach(() => {
  capturedProps = {};
  viewfinderProps = {};
  mockResolveUpload = undefined;
  mockSessionEpoch = 1;
  mockAuthResolved = true;
  mockPrivatePending = false;
  mockSignIn.mockReset().mockResolvedValue(undefined);
  mockPush.mockReset();
  setViewer('a');
  mockToast.mockReset();
  mockSelectTab.mockReset();
  mockCreatePost.mockReset();
  mockSetPendingShareMedia.mockReset();
});

describe('posting a capture', () => {
  it('keeps a guest capture local, even when the sign-in dialog is dismissed', async () => {
    setViewer(null);
    mockSignIn.mockRejectedValueOnce(new Error('cancelled'));
    const renderer = mountWithCapture();
    const capture = capturedProps.capture;
    expect(capture).toBeTruthy();
    expect(capturedProps.sessionPending).toBe(false);
    await act(async () => {
      (capturedProps.onSignIn as () => void)();
      void (capturedProps.onPublish as () => Promise<void>)();
      void (capturedProps.onAddText as () => Promise<void>)();
    });
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    expect(capturedProps.capture).toBe(capture);
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockSetPendingShareMedia).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockCreatePost).not.toHaveBeenCalled();
    expect(mockResolveUpload).toBeUndefined();
    setViewer('b');
    act(() => renderer.update(<CameraPage />));
    expect(capturedProps.onSignIn).toBeUndefined();
    expect(mockResolveUpload).toBeUndefined();
  });

  it.each(['SSO', 'private API'])('waits for %s before offering either exit', async (phase) => {
    mockAuthResolved = phase !== 'SSO';
    mockPrivatePending = phase === 'private API';
    mountWithCapture();
    expect(capturedProps.sessionPending).toBe(true);
    expect(capturedProps.onSignIn).toBeUndefined();
    await act(async () => {
      void (capturedProps.onPublish as () => Promise<void>)();
      void (capturedProps.onAddText as () => Promise<void>)();
    });
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(mockResolveUpload).toBeUndefined();
    expect(capturedProps.busy).toBe(false);
  });

  it('cancels a private transfer if the session becomes unavailable during upload', async () => {
    const renderer = mountWithCapture();
    act(() => {
      void (capturedProps.onAddText as () => Promise<void>)();
    });
    const { oxyServices } = jest.requireMock('@/lib/oxyServices') as {
      oxyServices: { assets: { upload: jest.Mock } };
    };
    await flushMicrotasks();
    expect(mockResolveUpload).toBeDefined();
    const signal = oxyServices.assets.upload.mock.calls.at(-1)?.[1].signal;
    expect(signal.aborted).toBe(false);
    mockPrivatePending = true;
    act(() => renderer.update(<CameraPage />));
    expect(signal.aborted).toBe(true);
    await settleUpload();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockSetPendingShareMedia).not.toHaveBeenCalled();
    expect(capturedProps.busy).toBe(false);
  });

  it('reports a stale account projection without starting an upload', async () => {
    mountWithCapture();
    signInAs(null);
    await act(async () => {
      await (capturedProps.onPublish as () => Promise<void>)();
    });
    expect(mockToast).toHaveBeenCalled();
    expect(mockCreatePost).not.toHaveBeenCalled();
    expect(mockResolveUpload).toBeUndefined();
    expect(capturedProps.capture).toBeTruthy();
  });

  it('hands the private upload to the pushed composer for the original viewer only', async () => {
    mountWithCapture();
    act(() => {
      void (capturedProps.onAddText as () => Promise<void>)();
    });
    await settleUpload();
    expect(mockSetPendingShareMedia).toHaveBeenCalledWith([
      { id: 'file_1', contentType: 'image/jpeg' },
    ]);
    expect(mockPush).toHaveBeenCalledWith('/compose');
    expect(mockCreatePost).not.toHaveBeenCalled();
  });

  it('never attaches an upload to the composer after a session change', async () => {
    mountWithCapture();
    act(() => {
      void (capturedProps.onAddText as () => Promise<void>)();
    });
    await flushMicrotasks();
    expect(mockResolveUpload).toBeDefined();
    mockSessionEpoch += 1;
    await settleUpload();
    expect(mockSetPendingShareMedia).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(capturedProps.busy).toBe(false);
  });
  it('creates ONE post however many times the button is pressed', async () => {
    // `createPost` never settles, which is exactly the window the bug lived in.
    mockCreatePost.mockReturnValue(new Promise(() => {}));
    mountWithCapture();

    const publish = capturedProps.onPublish as () => void;
    act(() => {
      void publish();
    });
    await settleUpload();
    // The upload has resolved; the post has not. Press again.
    act(() => {
      void publish();
    });
    // The second press returns at its first `await` and continues in a
    // microtask, so the second `createPost` would land AFTER this line without
    // a flush — and the assertion would pass over the bug it exists to catch.
    await flushMicrotasks();

    expect(mockCreatePost).toHaveBeenCalledTimes(1);
  });

  it('keeps the capture private until publication authorizes its audience', async () => {
    mockCreatePost.mockResolvedValue({ id: 'post_1' });
    mountWithCapture();
    await pressPublishAndSettle();

    const { oxyServices } = jest.requireMock('@/lib/oxyServices') as {
      oxyServices: { assets: { upload: jest.Mock } };
    };
    expect(oxyServices.assets.upload).toHaveBeenLastCalledWith(
      expect.objectContaining({ uri: 'file:///tmp/shot.jpg', type: 'image/jpeg' }),
      expect.objectContaining({ visibility: 'private' }),
    );
  });

  it('does not let the other exit race it either', async () => {
    mockCreatePost.mockReturnValue(new Promise(() => {}));
    mountWithCapture();

    act(() => {
      void (capturedProps.onPublish as () => void)();
    });
    await settleUpload();
    act(() => {
      void (capturedProps.onAddText as () => void)();
    });
    await flushMicrotasks();

    // Both exits are upload-then-do, and one capture must produce one of them.
    expect(mockSetPendingShareMedia).not.toHaveBeenCalled();
  });

  it('reports busy for the WHOLE operation, not just the upload', async () => {
    mockCreatePost.mockReturnValue(new Promise(() => {}));
    mountWithCapture();

    act(() => {
      void (capturedProps.onPublish as () => void)();
    });
    await settleUpload();

    // This is the flag the review disables its buttons on. It stayed true only
    // as long as the upload before the fix.
    expect(capturedProps.busy).toBe(true);
  });

  it('leaves after confirmation even when the local post model is unavailable', async () => {
    mockCreatePost.mockResolvedValue({ id: 'post_1' });
    mountWithCapture();

    await pressPublishAndSettle();

    expect(mockSelectTab).toHaveBeenCalledWith('index');
    expect(capturedProps.publishFailed).toBe(false);
  });

  it('keeps it when the store throws, too', async () => {
    mockCreatePost.mockRejectedValue(new Error('offline'));
    mountWithCapture();

    await pressPublishAndSettle();

    expect(capturedProps.capture).toBeTruthy();
    expect(capturedProps.publishFailed).toBe(true);
  });

  it('and lets the reader try again after a failure', async () => {
    mockCreatePost.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ id: 'post_1' });
    mountWithCapture();

    await pressPublishAndSettle();
    // The upload is cached by URI now, so the second press goes straight to the
    // store — which is exactly why the guard has to release on the failure path.
    await act(async () => {
      await (capturedProps.onPublish as () => Promise<void>)();
    });

    // The guard released on the failure path — otherwise the second press would
    // be a no-op and the capture would be stuck.
    expect(mockCreatePost).toHaveBeenCalledTimes(2);
  });

  it('does not publish an upload after the viewer changes', async () => {
    mountWithCapture();
    act(() => {
      void (capturedProps.onPublish as () => Promise<void>)();
    });
    mockSessionEpoch += 1;
    await settleUpload();
    expect(mockCreatePost).not.toHaveBeenCalled();
    expect(mockSelectTab).not.toHaveBeenCalled();
    expect(capturedProps.busy).toBe(false);
  });

  it('does not show a stale failure or navigate after the viewer changes', async () => {
    let reject!: (error: Error) => void;
    mockCreatePost.mockReturnValue(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    mountWithCapture();
    act(() => {
      void (capturedProps.onPublish as () => Promise<void>)();
    });
    await settleUpload();
    mockSessionEpoch += 1;
    setViewer('b');
    await act(async () => {
      reject(new Error('uncertain'));
      await Promise.resolve();
    });
    expect(capturedProps.publishFailed).toBe(false);
    expect(capturedProps.busy).toBe(false);
    expect(mockSelectTab).not.toHaveBeenCalled();
  });

  it.each(['same viewer', 'aba', 'logout', 'unmount'] as const)(
    'only warns the mounted original viewer about an uncertain result after %s',
    async (transition) => {
      let reject!: (error: Error) => void;
      mockCreatePost.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
      );
      const renderer = mountWithCapture();
      act(() => {
        void (capturedProps.onPublish as () => Promise<void>)();
      });
      await settleUpload();
      mockSessionEpoch += 1;
      if (transition === 'logout') setViewer(null);
      if (transition === 'aba') {
        setViewer('b');
        mockSessionEpoch += 1;
        setViewer('a');
      }
      if (transition === 'unmount') {
        act(() => renderer.unmount());
        mounted.splice(mounted.indexOf(renderer), 1);
      }
      await act(async () => {
        reject(new Error('unknown outcome'));
        await Promise.resolve();
      });
      if (transition === 'same viewer' || transition === 'aba') {
        expect(capturedProps.capture).toBeTruthy();
        expect(capturedProps.publishFailed).toBe(true);
      } else if (transition === 'logout') {
        expect(capturedProps.publishFailed).toBe(false);
      }
      expect(mockSelectTab).not.toHaveBeenCalled();
      expect(mockCreatePost).toHaveBeenCalledTimes(1);
    },
  );
});
