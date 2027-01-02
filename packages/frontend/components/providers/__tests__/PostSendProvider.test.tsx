import { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { QuickSendOptions } from '@oxy.so/bloom/engagement-bar';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { PostSendProvider } from '../PostSendProvider';
import { usePostQuickSend } from '@/components/Post/postQuickSend';

const mockWarn = jest.fn();
jest.mock('@oxy.so/core/logger', () => ({
  logger: { warn: (message: string, ...rest: unknown[]) => mockWarn(message, ...rest) },
}));
const mockOpen = jest.fn();
const mockFollowing = jest.fn();
let mockEpoch = 0;
const mockServices = {
  follows: { following: mockFollowing },
  http: { getSessionEpoch: () => mockEpoch },
};
let mockViewer: string | undefined;
let mockSupervision = { ready: true, isError: false, supervised: false };
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : null,
    isAuthenticated: !!mockViewer,
    canUsePrivateApi: !!mockViewer,
    oxyServices: mockServices,
  }),
}));
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => mockSupervision }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpen }));
jest.mock('@/utils/webUrl', () => ({ webUrl: (path: string) => `https://mention.org${path}` }));

let options: QuickSendOptions | undefined;
function Post({ id, clip, watch }: { id: string; clip?: number; watch?: boolean }) {
  const entry = usePostQuickSend(id, 'Send in Allo', clip, watch ? 'watch' : 'clips');
  useEffect(() => {
    options = entry;
  }, [entry]);
  return null;
}
let tree: ReactTestRenderer | undefined;
function render(id = 'one', clip?: number, watch = false) {
  const app = (
    <PostSendProvider>
      <Post id={id} clip={clip} watch={watch} />
    </PostSendProvider>
  );
  act(() => {
    if (tree) tree.update(app);
    else tree = create(app);
  });
  return options;
}
const follow = {
  id: 'friend',
  username: 'someone',
  name: { displayName: 'Sam' },
  avatar: 'sam.png',
};
function activePost(id?: string, clip?: number) {
  const entry = render(id, clip);
  if (!entry) throw new Error('Expected quick send on this post');
  return entry;
}
function read(entry: QuickSendOptions, signal = new AbortController().signal) {
  if (!entry.suggestions) throw new Error('Expected lazy suggestions');
  return entry.suggestions(signal);
}

beforeEach(() => {
  mockViewer = 'reader';
  signInAs(mockViewer);
  mockEpoch = 1;
  mockSupervision = { ready: true, isError: false, supervised: false };
  mockOpen.mockReset();
  mockWarn.mockReset();
  mockFollowing.mockReset().mockResolvedValue({ following: [follow] });
});
afterEach(() => {
  act(() => tree?.unmount());
  signOutForTests();
  tree = undefined;
  options = undefined;
});

it('waits for a hold and restricts suggestions to other local, identifiable accounts', async () => {
  mockFollowing.mockResolvedValue({
    following: [
      { id: 'reader', username: 'self' },
      { id: 'remote', type: 'federated', username: 'remote' },
      { id: 'not-local', isFederated: true, username: 'foreign' },
      { id: 'agent', type: 'automated', username: 'system' },
      { id: 'empty' },
      { id: 'bad/id', username: 'broken' },
      follow,
      follow,
      { id: 'next', username: 'second', type: 'local' },
    ],
  });
  const entry = activePost();
  expect(mockFollowing).not.toHaveBeenCalled();
  const people = await read(entry);
  expect(mockFollowing).toHaveBeenCalledWith('reader', { limit: 30 });
  expect(people).toMatchObject([
    { id: 'friend', name: 'Sam', picture: 'sam.png' },
    { id: 'next', name: 'second' },
  ]);
  expect(mockOpen).not.toHaveBeenCalled();
  await people[1].onSend();
  const message = encodeURIComponent('https://mention.org/p/one');
  expect(mockOpen).toHaveBeenCalledWith(
    { app: `allo://c/next?text=${message}`, web: `https://allo.you/c/next?text=${message}` },
    expect.any(String),
  );
  expect((await read(entry))[0].id).toBe('next');
  await people[0].onSend();
  await people[1].onSend();
  expect((await read(entry)).map((person) => person.id)).toEqual(['next', 'friend']);
  mockFollowing.mockResolvedValue({ following: [follow] });
  expect((await read(entry)).map((person) => person.id)).toEqual(['friend']);
});

it('changes gesture identity for a recycled row, including a clip at index zero', async () => {
  const from = activePost();
  const clip = activePost('one', 0);
  expect(clip.contextKey).not.toBe(from.contextKey);
  await (await read(clip))[0].onSend();
  expect(mockOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      web: `https://allo.you/c/friend?text=${encodeURIComponent('https://mention.org/clips/one/0')}`,
    }),
    expect.any(String),
  );
  expect(render('one', 1)?.contextKey).not.toBe(clip.contextKey);
  expect(render('two', 0)?.contextKey).not.toBe(clip.contextKey);
});

it('keeps a Watch destination distinct from the same clip and opens a draft after dismissal', async () => {
  const clip = activePost('one', 0);
  const watch = render('one', 0, true);
  if (!watch) throw new Error('Missing watch target');
  expect(watch.contextKey).not.toBe(clip.contextKey);
  const hold = new AbortController();
  const [person] = await read(watch, hold.signal);
  hold.abort();
  await person.onSend();
  const url = encodeURIComponent('https://mention.org/watch/one/0');
  expect(mockOpen).toHaveBeenCalledWith(
    { app: `allo://c/friend?text=${url}`, web: `https://allo.you/c/friend?text=${url}` },
    expect.any(String),
  );
});

it('refuses pending and displayed suggestions when the runtime advances before React rerenders', async () => {
  const entry = activePost();
  const [person] = await read(entry);
  const pending = read(entry);
  mockEpoch++;
  expect(await pending).toEqual([]);
  await person.onSend();
  const [next] = await read(entry);
  signInAs('other');
  await next.onSend();
  expect(await read(entry)).toEqual([]);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('discards a dismissed request and invalidates the chooser even across a round-trip to another viewer', async () => {
  const original = activePost();
  const [person] = await read(original);
  const hold = new AbortController();
  const pending = read(original, hold.signal);
  hold.abort();
  expect(await pending).toEqual([]);
  const beforeSwitch = read(original);
  mockViewer = 'other';
  expect(render()?.contextKey).not.toBe(original.contextKey);
  mockViewer = 'reader';
  render();
  expect(await beforeSwitch).toEqual([]);
  await person.onSend();
  expect(await read(original)).toEqual([]);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('keeps only the normal action for guests and restricted or unresolved viewers', () => {
  mockViewer = undefined;
  expect(render()).toBeUndefined();
  mockViewer = 'reader';
  for (const state of [
    { ready: false, supervised: false, isError: false },
    { ready: true, supervised: true, isError: false },
    { ready: true, supervised: false, isError: true },
  ]) {
    mockSupervision = state;
    expect(render()).toBeUndefined();
  }
  expect(mockFollowing).not.toHaveBeenCalled();
});

it('keeps the draft and identities out of failure logs and never retries delivery', () => {
  activePost().onError?.(new Error('draft and recipient'));
  expect(mockWarn).toHaveBeenCalledWith('Could not open a suggested Allo conversation');
  expect(mockOpen).not.toHaveBeenCalled();
});
