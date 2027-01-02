import {
  MAX_STORY_ANSWER_LENGTH,
  type HydratedStory,
  type StoryLayer,
} from '@mention/shared-types/story';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { authorUpdate, storyStickerSession, type StickerAction } from '../storyStickerService';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
const api = jest.mocked(authenticatedClient);
const base = { x: 0.5, y: 0.5, rotation: 0 };
const story: HydratedStory = {
  id: 'story one',
  kind: 'text',
  text: 'Test',
  audience: 'followers',
  fit: 'contain',
  createdAt: '2026-01-01',
  expiresAt: '2099-01-01',
  seen: false,
  liked: false,
  overlays: [
    { ...base, id: 'p/0', kind: 'poll', poll: { options: ['One', 'Two'] } },
    { ...base, id: 's', kind: 'slider', slider: { emoji: '🌊' } },
    { ...base, id: 'q', kind: 'question', text: 'Why?' },
    { ...base, id: 'r', kind: 'countdown', countdown: { endsAt: '2099-01-02' } },
    { ...base, id: 'a', kind: 'add_yours', addYours: { variant: 'prompt' } },
  ],
};
it('projects only author aggregates from matching sticker events', () => {
  const read = (overlayId: string, state: unknown) =>
    authorUpdate(story, { storyId: story.id, overlayId, state })?.state;
  expect(read('p/0', { responders: 4, counts: [3, 1], voted: 0 })).toEqual({
    responders: 4,
    counts: [3, 1],
  });
  expect(read('q', { responders: 1, text: 'private' })).toEqual({ responders: 1 });
  expect(read('s', { responders: 1, average: 0.25, value: 0.6 })).toEqual({
    responders: 1,
    average: 0.25,
  });
  expect(read('s', { responders: 0 })).toEqual({ responders: 0 });
  expect(read('r', { responders: 3 })).toEqual({ responders: 3 });
  expect(read('a', { responders: 2 })).toEqual({ responders: 2 });
  expect(read('s', { responders: 1, average: NaN })).toBeUndefined();
  expect(read('p/0', { responders: 3, counts: [1, 1, 1] })).toBeUndefined();
  expect(read('p/0', { responders: 3, counts: [1, -2] })).toBeUndefined();
  expect(read('p/0', { responders: 3, counts: [1, 1] })).toBeUndefined();
  expect(read('q', { responders: -1 })).toBeUndefined();
  expect(read('gone', { responders: 1 })).toBeUndefined();
  expect(authorUpdate(story, null)).toBeUndefined();
});

function start({ item = story, owner = 'author', canPost = true } = {}) {
  const session = storyStickerSession('reader', owner, () => item, canPost);
  if (!session) throw new Error('Missing sticker session');
  return session;
}
function replace(id: string, change: Partial<StoryLayer>) {
  return {
    ...story,
    overlays: story.overlays.map((layer) => (layer.id === id ? { ...layer, ...change } : layer)),
  };
}
beforeEach(() => {
  jest.resetAllMocks();
  signInAs('reader');
});
afterEach(signOutForTests);

it('posts the exact sticker and returns the reader-specific server state', async () => {
  const session = start();
  const state = { voted: 0, counts: [3, 2] };
  api.post.mockResolvedValueOnce({ data: { state } } as never);
  expect(await session.respond('p/0', { kind: 'poll', option: 0 })).toEqual(state);
  expect(api.post).toHaveBeenCalledWith(
    '/stories/story%20one/stickers/p%2F0/vote',
    { option: 0 },
    expect.objectContaining({ signal: expect.anything() }),
  );
});

it('sends zero slider values, trims answers and uses PUT or DELETE for reminders', async () => {
  const session = start();
  const result = { data: { state: {} } } as never;
  api.post.mockResolvedValue(result);
  api.put.mockResolvedValue(result);
  api.delete.mockResolvedValue(result);
  await session.respond('s', { kind: 'slider', value: 0 });
  await session.respond('q', { kind: 'question', text: '  Short answer  ' });
  await session.respond('r', { kind: 'countdown', on: true });
  await session.respond('r', { kind: 'countdown', on: false });
  expect(api.post).toHaveBeenCalledWith(
    expect.stringMatching(/s\/slide$/),
    { value: 0 },
    expect.anything(),
  );
  expect(api.post).toHaveBeenCalledWith(
    expect.stringMatching(/q\/answers$/),
    { text: 'Short answer' },
    expect.anything(),
  );
  expect(api.put).toHaveBeenCalledWith(
    expect.stringMatching(/r\/reminder$/),
    undefined,
    expect.anything(),
  );
  expect(api.delete).toHaveBeenCalledWith(expect.stringMatching(/r\/reminder$/), expect.anything());
});

it.each<[string, StickerAction]>([
  ['p/0', { kind: 'poll', option: 2 }],
  ['p/0', { kind: 'poll', option: -1 }],
  ['p/0', { kind: 'poll', option: 0.2 }],
  ['q', { kind: 'question', text: '  ' }],
  ['q', { kind: 'question', text: 'a'.repeat(MAX_STORY_ANSWER_LENGTH + 1) }],
  ['s', { kind: 'slider', value: 2 }],
  ['s', { kind: 'slider', value: NaN }],
  ['s', { kind: 'poll', option: 0 }],
  ['elsewhere', { kind: 'question', text: 'No' }],
])('rejects invalid input for %s %p before touching the network', async (id, action) => {
  await expect(start().respond(id, action)).rejects.toThrow();
  expect(api.post).not.toHaveBeenCalled();
});

it('checks current permissions, availability, expiry, one-shot answers and shared questions', async () => {
  const vote = { kind: 'poll', option: 1 } as const;
  for (const scope of [
    { owner: 'reader' },
    { canPost: false },
    { item: { ...story, expiresAt: '2020-01-01' } },
    { item: replace('p/0', { state: { voted: 0 } }) },
  ])
    await expect(start(scope).respond('p/0', vote)).rejects.toThrow();
  await expect(
    start({ item: replace('s', { state: { value: 0 } }) }).respond('s', {
      kind: 'slider',
      value: 0.5,
    }),
  ).rejects.toThrow();
  await expect(
    start({ item: replace('q', { question: { answer: 'Existing' } }) }).respond('q', {
      kind: 'question',
      text: 'New',
    }),
  ).rejects.toThrow();
  await expect(
    start({ item: replace('r', { countdown: { endsAt: '2020-01-01' } }) }).respond('r', {
      kind: 'countdown',
      on: true,
    }),
  ).rejects.toThrow();
  expect(
    storyStickerSession('reader', 'author', () => ({ ...story, revealed: false }), true),
  ).toBeNull();
  expect(
    storyStickerSession('reader', 'author', () => ({ ...story, kind: 'post' }), true),
  ).toBeNull();
  expect(storyStickerSession('someone', 'author', () => story, true)).toBeNull();
  expect(api.post).not.toHaveBeenCalled();
  expect(api.put).not.toHaveBeenCalled();
});

it('reads only the author’s responses and hides only an answer', async () => {
  await expect(start().responses('q')).rejects.toThrow();
  await expect(start().hide('q', 'r')).rejects.toThrow();
  const session = start({ owner: 'reader' });
  await expect(session.hide('s', 'r')).rejects.toThrow();
  await expect(session.responses('a')).rejects.toThrow();
  await expect(start({ owner: 'reader', canPost: false }).hide('q', 'r')).rejects.toThrow();
  expect(api.get).not.toHaveBeenCalled();
  expect(api.delete).not.toHaveBeenCalled();
  const data = { total: 1, responses: [{ id: 'r' }] };
  api.get.mockResolvedValue({ data } as never);
  expect(await session.responses('q')).toEqual(data);
  await session.hide('q', 'r?');
  expect(api.delete).toHaveBeenCalledWith(
    '/stories/story%20one/stickers/q/responses/r%3F',
    expect.anything(),
  );
});

it('requires the chain prompt to match this story, author and overlay', async () => {
  const session = start();
  const data = {
    prompt: { storyId: story.id, overlayId: 'a', user: { id: 'author' } },
    responses: [],
  };
  api.get.mockResolvedValueOnce({ data } as never);
  expect(await session.chain('a')).toEqual(data);
  expect(api.get).toHaveBeenCalledWith('/stories/stickers/a/add-yours', expect.anything());
  api.get.mockResolvedValueOnce({
    data: { ...data, prompt: { ...data.prompt, storyId: 'other' } },
  } as never);
  await expect(session.chain('a')).rejects.toThrow();
  await expect(session.chain('q')).rejects.toThrow();
});

it('aborts the request and rejects a late result even after switching back to the reader', async () => {
  const session = start();
  api.post.mockResolvedValue({ data: { state: { voted: 0 } } } as never);
  const pending = session.respond('p/0', { kind: 'poll', option: 0 });
  const signal = api.post.mock.calls[0][2]?.signal;
  signInAs('other');
  signInAs('reader');
  expect(signal?.aborted).toBe(true);
  await expect(pending).rejects.toThrow();
  await expect(session.chain('a')).rejects.toThrow();
  expect(api.get).not.toHaveBeenCalled();
});

it('discards author-only data if the viewer leaves', async () => {
  const session = start({ owner: 'reader' });
  api.get.mockResolvedValueOnce({ data: { responses: [{ text: 'private' }] } } as never);
  const pending = session.responses('q');
  session.close();
  await expect(pending).rejects.toThrow();
});
