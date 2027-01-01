import type { HydratedStory, StoryHighlightResponse } from '@mention/shared-types/story';
import { QueryClient } from '@tanstack/react-query';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { confirmDialog } from '@/utils/alerts';
import { presentCancelableSheet } from '@/utils/sheet';
import { ownStoryActions } from '../highlightActions';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));
jest.mock('@/lib/i18n', () => ({ t: (key: string) => key }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/components/common/ActionMenu', () => ({ showCancelableActionMenu: jest.fn() }));
jest.mock('@/utils/sheet', () => ({ presentCancelableSheet: jest.fn() }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));

const current = { id: 'image' } as HydratedStory;
const earlier = { id: 'text' } as HydratedStory;
const detail = {
  isOwn: true,
  user: { id: 'reader' },
  items: [earlier, current],
  highlight: { id: 'a/b', title: 'Trip' },
} as StoryHighlightResponse;
const close = jest.fn();
const menu = jest.mocked(showCancelableActionMenu);
const sheet = jest.mocked(presentCancelableSheet);
const confirm = jest.mocked(confirmDialog);
const api = jest.mocked(authenticatedClient);
let client: QueryClient;

function select(key: string) {
  menu.mockImplementationOnce(async ({ groups }) => {
    const action = groups.flat().find((item) => item.label === `stories.highlight.${key}`);
    if (!action) throw new Error('Missing action');
    action.onPress();
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient();
  signInAs('reader');
});

afterEach(() => {
  client.clear();
  signOutForTests();
});

it('keeps the source viewer paused through the add sheet and aborts on account turnover', async () => {
  select('addTitle');
  let release!: () => void;
  sheet.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve(undefined);
      }),
  );
  const ended = jest.fn();
  const action = ownStoryActions('reader', current, client).then(ended);
  await Promise.resolve();
  expect(menu.mock.calls[0][0].groups.flat()).toHaveLength(1);
  const options = sheet.mock.calls[0][1];
  expect(options.label).toBe('stories.highlight.addTitle');
  expect(options.signal.aborted).toBe(false);
  expect(ended).not.toHaveBeenCalled();
  signInAs('other');
  expect(options.signal.aborted).toBe(true);
  release();
  await action;
  expect(ended).toHaveBeenCalledTimes(1);
});

it('can edit only a verified personal highlight and closes the viewer before editing', async () => {
  await ownStoryActions('reader', current, client, { ...detail, isOwn: false }, close);
  await ownStoryActions('someone', current, client, detail, close);
  expect(menu).not.toHaveBeenCalled();
  select('edit');
  await ownStoryActions('reader', current, client, detail, close);
  expect(menu.mock.calls[0][0].groups.flat().map((action) => action.label)).toEqual([
    'stories.highlight.edit',
    'stories.highlight.remove',
    'stories.highlight.delete',
  ]);
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(sheet.mock.invocationCallOrder[0]);
  expect(sheet.mock.calls[0][1].label).toBe('stories.highlight.edit');
});

it('only patches remaining ids on confirmed removal, never the archived story or the cover', async () => {
  select('remove');
  confirm.mockResolvedValue(true);
  api.patch.mockResolvedValueOnce({ data: detail });
  await ownStoryActions('reader', current, client, detail, close);
  expect(confirm.mock.calls[0][0]).toMatchObject({
    title: 'stories.highlight.removeTitle',
    destructive: true,
  });
  expect(api.patch).toHaveBeenCalledWith(
    '/stories/highlights/a%2Fb',
    { storyIds: ['text'] },
    expect.anything(),
  );
  expect(api.delete).not.toHaveBeenCalled();
});

it.each(['remove', 'delete'])('confirms the last story separately before %s', async (action) => {
  select(action);
  confirm.mockResolvedValue(true);
  await ownStoryActions('reader', current, client, { ...detail, items: [current] }, close);
  expect(confirm.mock.calls[0][0]).toMatchObject({
    title: 'stories.highlight.deleteTitle',
    message:
      action === 'remove'
        ? 'stories.highlight.deleteLastMessage'
        : 'stories.highlight.deleteMessage',
  });
  expect(api.delete).toHaveBeenCalledWith('/stories/highlights/a%2Fb', expect.anything());
  expect(api.patch).not.toHaveBeenCalled();
});

it('has no destructive side effects after cancel, dismiss or a switch during confirmation', async () => {
  await ownStoryActions('reader', current, client, detail, close);
  expect(close).not.toHaveBeenCalled();
  select('remove');
  confirm.mockResolvedValueOnce(false);
  await ownStoryActions('reader', current, client, detail, close);
  select('delete');
  confirm.mockImplementationOnce(async () => {
    signInAs('other');
    signInAs('reader');
    return true;
  });
  await ownStoryActions('reader', current, client, detail, close);
  expect(api.delete).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

it('reports write failure without retrying a deletion', async () => {
  select('delete');
  confirm.mockResolvedValue(true);
  api.delete.mockRejectedValue(new Error('offline'));
  await ownStoryActions('reader', current, client, detail, close);
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(toast).toHaveBeenCalledWith('stories.highlight.saveFailed', { type: 'error' });
});
