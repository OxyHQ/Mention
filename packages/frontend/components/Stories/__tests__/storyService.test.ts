import { MAX_STORY_SEEN_BATCH } from '@mention/shared-types/story';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { readStoryTray, storyReceipts } from '../storyService';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn() },
}));

const get = authenticatedClient.get as jest.Mock;
const post = authenticatedClient.post as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  signInAs('alice');
  get.mockResolvedValue({ data: { users: ['only for Alice'] } });
  post.mockResolvedValue({ data: { marked: 1 } });
});
afterEach(() => {
  signOutForTests();
  jest.useRealTimers();
  jest.clearAllMocks();
});

it('loads only for the active reader and discards a stale or cancelled result', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  expect(await readStoryTray('bob', signal)).toEqual([]);
  expect(get).not.toHaveBeenCalled();
  expect(await readStoryTray('alice', signal)).toEqual(['only for Alice']);
  expect(get).toHaveBeenCalledWith('/stories/tray', { signal });
  const previous = readStoryTray('alice', signal);
  signInAs('bob');
  expect(await previous).toEqual([]);
  const current = readStoryTray('bob', signal);
  controller.abort();
  expect(await current).toEqual([]);
  expect(await readStoryTray('bob', signal)).toEqual([]);
  expect(get).toHaveBeenCalledTimes(3);
});

it('batches visible ids once and commits only after the authenticated response', async () => {
  const commit = jest.fn();
  const receipts = storyReceipts('alice', commit);
  receipts.add('one');
  receipts.add('one');
  receipts.add('two');
  jest.advanceTimersByTime(1499);
  expect(post).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(post).toHaveBeenCalledWith(
    '/stories/seen',
    { ids: ['one', 'two'] },
    { signal: expect.anything() },
  );
  expect(commit).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(commit).toHaveBeenCalledWith(new Set(['one', 'two']));
  receipts.add('one');
  jest.advanceTimersByTime(2000);
  expect(post).toHaveBeenCalledTimes(1);
  receipts.stop();
});

it.each([1499, 1500, 1501])(
  'flushes a closing viewer exactly once at %i ms without cancelling the last reply',
  async (elapsed) => {
    const commit = jest.fn();
    const receipts = storyReceipts('alice', commit);
    receipts.add('frame');
    jest.advanceTimersByTime(elapsed);
    receipts.finish();
    receipts.finish();
    receipts.add('late');
    jest.advanceTimersByTime(5000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toEqual({ ids: ['frame'] });
    const signal = post.mock.calls[0][2].signal;
    expect(signal.aborted).toBe(false);
    await Promise.resolve();
    expect(commit).toHaveBeenCalledTimes(1);
    signInAs('bob');
    expect(signal.aborted).toBe(false);
  },
);

it('cancels a closing batch and an older in-flight batch together if the reader changes', async () => {
  const commit = jest.fn();
  const receipts = storyReceipts('alice', commit);
  receipts.add('first');
  jest.advanceTimersByTime(1500);
  receipts.add('second');
  receipts.finish();
  expect(post.mock.calls.map((args) => args[1].ids)).toEqual([['first'], ['second']]);
  signInAs('bob');
  signInAs('alice');
  await Promise.resolve();
  expect(post.mock.calls.every((args) => args[2].signal.aborted)).toBe(true);
  expect(commit).not.toHaveBeenCalled();
});

it('flushes a full batch immediately and sends the remainder on its own timer', async () => {
  const receipts = storyReceipts('alice', jest.fn());
  for (let n = 0; n <= MAX_STORY_SEEN_BATCH; n++) receipts.add(String(n));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1].ids).toHaveLength(MAX_STORY_SEEN_BATCH);
  jest.advanceTimersByTime(1500);
  expect(post.mock.calls[1][1].ids).toEqual([String(MAX_STORY_SEEN_BATCH)]);
  receipts.stop();
});

it('drops pending ids across sign-out, even when the same account returns', () => {
  const receipts = storyReceipts('alice', jest.fn());
  receipts.add('one');
  signInAs(null);
  signInAs('alice');
  receipts.add('two');
  jest.advanceTimersByTime(3000);
  expect(post).not.toHaveBeenCalled();
  receipts.stop();
});

it('aborts an in-flight receipt on account switch and ignores a late success', async () => {
  const commit = jest.fn();
  const receipts = storyReceipts('alice', commit);
  receipts.add('one');
  jest.advanceTimersByTime(1500);
  const { signal } = post.mock.calls[0][2];
  expect(signal.aborted).toBe(false);
  signInAs('bob');
  expect(signal.aborted).toBe(true);
  signInAs('alice');
  await Promise.resolve();
  expect(commit).not.toHaveBeenCalled();
  receipts.stop();
});

it('retries only on a fresh visit after a failed request', async () => {
  post.mockRejectedValueOnce(new Error('offline fixture'));
  const commit = jest.fn();
  const receipts = storyReceipts('alice', commit);
  receipts.add('one');
  jest.advanceTimersByTime(1500);
  await Promise.resolve();
  jest.advanceTimersByTime(3000);
  expect(commit).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
  receipts.add('one');
  jest.advanceTimersByTime(1500);
  await Promise.resolve();
  expect(commit).toHaveBeenCalledWith(new Set(['one']));
  receipts.stop();
});
