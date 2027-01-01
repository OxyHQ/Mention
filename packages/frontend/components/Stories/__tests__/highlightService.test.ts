import { QueryClient } from '@tanstack/react-query';
import type { HydratedStory, StoryLayer } from '@mention/shared-types/story';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  highlightFields,
  orderedStories,
  readHighlight,
  saveHighlight,
  uniqueStories,
} from '../highlightService';
import { storyLink } from '../storyLink';
import { storySession } from '../storySession';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));

const api = jest.mocked(authenticatedClient);
const recent = { id: 'recent', createdAt: '2026-12-25' } as HydratedStory;
const old = { id: 'old', createdAt: '2026-08-10' } as HydratedStory;
const own = {
  user: { id: 'reader' },
  isOwn: true,
  highlight: { id: 'summer', title: 'Summer' },
  items: [old],
};
const key = viewerQueryKeys.storyHighlights('reader', 'reader');
let client: QueryClient;
let controller: AbortController;

beforeEach(() => {
  jest.resetAllMocks();
  signInAs('reader');
  controller = new AbortController();
  client = new QueryClient();
});

afterEach(() => {
  client.clear();
  signOutForTests();
});

it('keeps the newest-first archive but saves the unique stories from oldest to newest', () => {
  const mixed = [recent, old, { ...old, text: 'duplicate' }];
  expect(uniqueStories(mixed)).toEqual([recent, old]);
  expect(orderedStories(mixed)).toEqual([old, recent]);
  expect(highlightFields('  Summer ', mixed, { storyId: recent.id })).toEqual({
    title: 'Summer',
    storyIds: ['old', 'recent'],
    coverStoryId: 'recent',
  });
  expect(highlightFields('My trip', [old], { storyId: recent.id })).toEqual({
    title: 'My trip',
    storyIds: ['old'],
  });
  expect(highlightFields('My trip', [old], { mediaId: 'portrait', url: 'file:///local' })).toEqual({
    title: 'My trip',
    storyIds: ['old'],
    coverMediaId: 'portrait',
  });
  expect(highlightFields('x', [], {})).toBeNull();
  expect(highlightFields('   ', mixed, {})).toBeNull();
  expect(highlightFields('x'.repeat(31), mixed, {})).toBeNull();
  const hundred = Array.from({ length: 100 }, (_, n) => ({ ...old, id: String(n) }));
  expect(highlightFields('x'.repeat(30), hundred, {})?.storyIds).toHaveLength(100);
  expect(highlightFields('x', [...hundred, old], {})).toBeNull();
});

it('keeps the archive and visible highlights isolated by reader and author', () => {
  expect(viewerQueryKeys.storyArchive('reader')).not.toEqual(viewerQueryKeys.storyArchive('other'));
  expect(viewerQueryKeys.storyArchive('reader')).not.toEqual(viewerQueryKeys.storyTray('reader'));
  expect(key).not.toEqual(viewerQueryKeys.storyHighlights('other', 'reader'));
  expect(key).not.toEqual(viewerQueryKeys.storyHighlights('reader', 'other'));
  expect(viewerQueryKeys.storyHighlight('reader', 'reader', 'id').slice(0, -1)).toEqual(key);
});

it('checks the author and ownership from the hydrated detail before offering a write', async () => {
  api.get.mockResolvedValue({ data: own });
  await expect(readHighlight('reader', 'another', 'summer', controller.signal)).rejects.toThrow();
  await expect(readHighlight('reader', 'reader', 'wrong-id', controller.signal)).rejects.toThrow();
  api.get.mockResolvedValue({ data: { ...own, isOwn: false } });
  await expect(readHighlight('reader', 'reader', 'summer', controller.signal)).rejects.toThrow();
  await expect(readHighlight('viewer', 'reader', 'summer', controller.signal)).rejects.toThrow();
  controller.abort();
  await expect(readHighlight('reader', 'reader', 'summer', controller.signal)).rejects.toThrow();
  expect(api.get).toHaveBeenCalledTimes(3);
});

it('cancels a pending read even if the viewer switches back before it answers', async () => {
  let release!: () => void;
  api.get.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ data: own });
      }),
  );
  const read = readHighlight('reader', 'reader', 'summer', controller.signal);
  const signal = api.get.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  signInAs('other');
  signInAs('reader');
  expect(signal?.aborted).toBe(true);
  release();
  await expect(read).rejects.toThrow();
});

it('updates only the current owner after confirmed creates, edits and 204 deletes', async () => {
  const other = viewerQueryKeys.storyHighlights('another', 'reader');
  const existing = { id: 'winter' };
  client.setQueryData(key, [existing]);
  client.setQueryData(other, [existing]);
  api.post.mockResolvedValue({ data: own });
  const fields = { title: 'Summer', storyIds: ['old'] };
  await saveHighlight(client, 'reader', controller.signal, { action: 'create', fields });
  expect(api.post).toHaveBeenCalledWith('/stories/highlights', fields, {
    signal: controller.signal,
  });
  expect(client.getQueryData(key)).toEqual([own.highlight, existing]);
  const edit = { ...own.highlight, title: 'Spring' };
  api.patch.mockResolvedValue({ data: { ...own, highlight: edit } });
  await saveHighlight(client, 'reader', controller.signal, {
    action: 'update',
    id: 'summer',
    fields: { title: 'Spring' },
  });
  expect(client.getQueryData(key)).toEqual([edit, existing]);
  api.delete.mockResolvedValue({ data: undefined });
  await saveHighlight(client, 'reader', controller.signal, { action: 'delete', id: 'summer' });
  expect(api.delete).toHaveBeenCalledWith('/stories/highlights/summer', {
    signal: controller.signal,
  });
  expect(client.getQueryData(key)).toEqual([existing]);
  expect(client.getQueryData(other)).toEqual([existing]);
});

it('rejects malformed success, cancelled writes, and responses from a previous session', async () => {
  client.setQueryData(key, []);
  const create = { action: 'create' as const, fields: { title: 'Summer', storyIds: ['old'] } };
  api.post.mockResolvedValueOnce({ data: { ...own, isOwn: false } });
  await expect(saveHighlight(client, 'reader', controller.signal, create)).rejects.toThrow();
  const session = storySession('reader');
  if (!session) throw new Error('No valid viewer');
  api.post.mockResolvedValueOnce({ data: own });
  const request = saveHighlight(client, 'reader', session.signal, create);
  signInAs(null);
  signInAs('reader');
  await request;
  await saveHighlight(client, 'reader', session.signal, create);
  await saveHighlight(client, 'other', controller.signal, create);
  expect(client.getQueryData(key)).toEqual([]);
  expect(api.post).toHaveBeenCalledTimes(2);
});

it('restores profile, tag, location and HTTPS targets without accepting app or script links', () => {
  const link = (kind: StoryLayer['kind'], text?: string, url?: string) =>
    storyLink({ kind, text, url } as StoryLayer);
  expect(link('mention', ' @reader@elsewhere.test ')).toEqual({ href: '/@reader@elsewhere.test' });
  expect(link('mention', '@../../account')).toBeNull();
  expect(link('hashtag', '#viaje aquí')).toEqual({ href: '/hashtag/viaje%20aqu%C3%AD' });
  expect(link('location', 'Cafè & tea')).toEqual({ href: '/search?q=Caf%C3%A8%20%26%20tea' });
  expect(link('link', 'go', 'https://example.org/')).toEqual({ url: 'https://example.org/' });
  for (const target of [
    'javascript:alert(1)',
    'file:///a',
    'https://name@host.test',
    'not a URL',
  ]) {
    expect(link('link', 'go', target)).toBeNull();
  }
  expect(link('hashtag', '#')).toBeNull();
  expect(link('mention')).toBeNull();
  expect(link('text', 'Hi')).toBeNull();
});
