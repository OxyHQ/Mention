import { useLayoutEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AssetUploadOptions } from '@oxy.so/core';
import { useCaptureUpload } from '../useCaptureUpload';

let mockEpoch = 1;
let mockAccount: string | null = 'viewer';
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockAccount }));
const mockUpload = jest.fn();
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getSessionEpoch: () => mockEpoch },
    assets: { upload: (...args: unknown[]) => mockUpload(...args) },
  },
}));
jest.mock('@oxy.so/core/logger', () => ({ logger: { warn: jest.fn() } }));

const capture = { uri: 'file:///capture.mp4', kind: 'video' as const, mimeType: 'video/mp4' };
let current: ReturnType<typeof useCaptureUpload>;
let renderer: ReactTestRenderer;
let options: AssetUploadOptions;
let finish: (value: unknown) => void;
function Harness({ active = true }: { active?: boolean }) {
  const state = useCaptureUpload(active);
  useLayoutEffect(() => {
    current = state;
  }, [state]);
  return null;
}
beforeEach(() => {
  mockAccount = 'viewer';
  mockEpoch = 1;
  mockUpload.mockImplementation((_capture, nextOptions) => {
    options = nextOptions;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  act(() => {
    renderer = create(<Harness />);
  });
});
afterEach(() => {
  act(() => renderer.unmount());
});

test('passes browser files directly, validates the server MIME and allows a poster only for unused uploads', async () => {
  const file = { name: 'short.mp4' } as File;
  let pending: ReturnType<typeof current.upload>;
  for (const [mime, links, allowed] of [
    ['image/jpeg', [], false],
    ['video/mp4', [{ id: 'in-use' }], false],
    ['video/mp4', [], true],
  ] as const) {
    act(() => {
      current.reset();
      pending = current.upload({ ...capture, file });
    });
    expect(mockUpload).toHaveBeenLastCalledWith(
      file,
      expect.objectContaining({ visibility: 'private' }),
    );
    await act(async () => {
      finish({ file: { id: 'file', mime, links } });
      const result = await pending;
      expect(Boolean(result?.unlinked)).toBe(allowed);
      expect(Boolean(result)).toBe(mime === 'video/mp4');
    });
  }
});

test('reports preparation, transfer and verification without declaring success early', async () => {
  let pending: ReturnType<typeof current.upload>;
  act(() => {
    pending = current.upload(capture);
  });
  expect(options.visibility).toBe('private');
  for (const phase of ['hash', 'upload', 'verify'] as const) {
    act(() => options.onStageProgress?.({ phase, loaded: 50, total: 100 }));
    expect(current.progress?.phase).toBe(phase);
    expect(current.busy).toBe(true);
  }
  await act(async () => {
    finish({ file: { id: 'private-file' } });
    await pending;
  });
  expect(current.busy).toBe(false);
  expect(current.progress).toBeNull();
  act(() => options.onStageProgress?.({ phase: 'upload', loaded: 100, total: 100 }));
  expect(current.progress).toBeNull();
});

test.each(['blur', 'reset', 'unmount'])(
  '%s aborts transport and ignores a late successful result',
  async (action) => {
    let pending: ReturnType<typeof current.upload>;
    act(() => {
      pending = current.upload(capture);
    });
    const signal = options.signal;
    act(() => {
      if (action === 'blur') renderer.update(<Harness active={false} />);
      else if (action === 'reset') current.reset();
      else renderer.unmount();
    });
    expect(signal?.aborted).toBe(true);
    if (action !== 'unmount') {
      expect(current.busy).toBe(false);
      expect(current.progress).toBeNull();
    }
    await act(async () => {
      options.onStageProgress?.({ phase: 'upload', loaded: 100, total: 100 });
      finish({ file: { id: 'late-file' } });
      expect(await pending).toBeNull();
    });
  },
);

test('never returns a cached id or a late upload across account or session changes', async () => {
  mockUpload.mockResolvedValueOnce({ file: { id: 'first', mime: 'video/mp4' } });
  await act(async () => {
    expect((await current.upload(capture))?.media.id).toBe('first');
    expect((await current.upload(capture))?.media.id).toBe('first');
    mockEpoch++;
    const pending = current.upload(capture);
    mockAccount = 'second';
    finish({ file: { id: 'stale', mime: 'video/mp4' } });
    expect(await pending).toBeNull();
    mockAccount = null;
    expect(await current.upload(capture)).toBeNull();
  });
});
