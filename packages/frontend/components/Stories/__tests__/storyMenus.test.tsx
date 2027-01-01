import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import type { HydratedStory, StoryTrayUser } from '@mention/shared-types/story';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import ReportModal from '@/components/report/ReportModal';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { confirmDialog } from '@/utils/alerts';
import { presentCancelableSheet } from '@/utils/sheet';
import { openHighlightSheet } from '../openHighlightSheet';
import { showStoryMenu, showStoryViewers } from '../storyMenus';
import { type StoryAction, refreshReveal, reportStory, setStoryLiked } from '../storyActionService';
import StoryViewers from '../StoryViewers';

jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn() },
}));
jest.mock('@/lib/i18n', () => ({ t: (key: string) => key }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/components/common/ActionMenu', () => ({ showCancelableActionMenu: jest.fn() }));
jest.mock('@/components/report/ReportModal', () => ({ __esModule: true, default: () => null }));
jest.mock('@/utils/sheet', () => ({ presentCancelableSheet: jest.fn() }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('../openHighlightSheet', () => ({ openHighlightSheet: jest.fn() }));
jest.mock('../StoryViewers', () => ({ __esModule: true, default: () => null }));

const menu = jest.mocked(showCancelableActionMenu);
const confirm = jest.mocked(confirmDialog);
const api = jest.mocked(authenticatedClient);
const close = jest.fn();
const dismiss = jest.fn();
const sheet = jest.mocked(presentCancelableSheet);
const viewer = 'a';
const item = { id: 'id/1', viewerCount: 4, liked: false, seen: true } as HydratedStory;
const sibling = { ...item, id: 'sibling' };
const tray = viewerQueryKeys.storyTray(viewer);
let controller: AbortController;
let client: QueryClient;

function target(owner = viewer): StoryAction {
  return { viewer, owner, client, signal: controller.signal, item };
}
function group(owner: string, items = [item]) {
  return { user: { id: owner }, isOwn: owner === viewer, items } as StoryTrayUser;
}
function seed(owner: string, items = [item]) {
  for (const key of [
    tray,
    viewerQueryKeys.profileStories(viewer, owner),
    viewerQueryKeys.storyLink(viewer, sibling.id),
    viewerQueryKeys.storyLink(viewer, item.id),
  ]) {
    client.setQueryData(key, [group(owner, items)]);
  }
}
function choose(label: string) {
  menu.mockImplementationOnce(async ({ groups }) => {
    const row = groups.flat().find((entry) => entry.label === label);
    if (!row) throw new Error('Missing menu item');
    row.onPress();
  });
}
function visitSheet(visit: (tree: TestRenderer.ReactTestInstance) => void) {
  sheet.mockImplementationOnce(async (render) => {
    let mounted!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      const content = render({ dismiss, present: jest.fn() });
      if (!isValidElement(content)) throw new Error('No sheet');
      mounted = TestRenderer.create(content);
    });
    act(() => visit(mounted.root));
    act(() => mounted.unmount());
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  controller = new AbortController();
  client = new QueryClient();
  signInAs(viewer);
});
afterEach(() => {
  controller.abort();
  client.clear();
  signOutForTests();
});

it('offers add and delete only for the author and preserves the highlight picker', async () => {
  choose('stories.highlight.addTitle');
  await showStoryMenu(target(), close);
  expect(menu.mock.calls[0][0].groups.flat().map((row) => row.label)).toEqual([
    'stories.highlight.addTitle',
    'stories.menu.delete',
  ]);
  expect(openHighlightSheet).toHaveBeenCalledWith(viewer, { items: [item], add: true });
  expect(api.delete).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('does not delete after cancellation or a switch during confirmation', async () => {
  for (const approved of [false, true]) {
    choose('stories.menu.delete');
    confirm.mockImplementationOnce(async () => {
      if (approved) signInAs('other');
      return approved;
    });
    await showStoryMenu(target(), close);
  }
  expect(confirm.mock.calls[0][0]).toMatchObject({
    destructive: true,
    title: 'stories.delete.title',
  });
  expect(api.delete).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('deletes only the confirmed item from active reels and invalidates its archive and highlights', async () => {
  seed(viewer, [item, sibling]);
  const archive = viewerQueryKeys.storyArchive(viewer);
  const highlight = viewerQueryKeys.storyHighlight(viewer, viewer, 'highlight');
  client.setQueryData(archive, { pages: [] });
  client.setQueryData(highlight, { items: [item] });
  choose('stories.menu.delete');
  confirm.mockResolvedValue(true);
  await showStoryMenu(target(), close);
  expect(api.delete).toHaveBeenCalledWith('/stories/id%2F1', { signal: controller.signal });
  expect(close).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(tray)).toEqual([group(viewer, [sibling])]);
  expect(client.getQueryData(viewerQueryKeys.storyLink(viewer, sibling.id))).toEqual([
    group(viewer, [sibling]),
  ]);
  expect(client.getQueryState(archive)?.isInvalidated).toBe(true);
  expect(client.getQueryState(highlight)?.isInvalidated).toBe(true);
});

it('removes an empty author group only after the server confirms the deletion', async () => {
  seed(viewer);
  confirm.mockResolvedValue(true);
  choose('stories.menu.delete');
  api.delete.mockRejectedValueOnce(new Error('Network'));
  await expect(showStoryMenu(target(), close)).rejects.toThrow('Network');
  expect(client.getQueryData(tray)).toEqual([group(viewer)]);
  expect(close).not.toHaveBeenCalled();
  choose('stories.menu.delete');
  await showStoryMenu(target(), close);
  expect(client.getQueryData(tray)).toEqual([]);
});

it('mutes only the author in the tray and leaves their profile and other authors alone', async () => {
  const owner = 'person/a';
  seed(owner);
  client.setQueryData(tray, [group(owner), group(viewer)]);
  choose('stories.menu.mute');
  await showStoryMenu(target(owner), close);
  expect(menu.mock.calls[0][0].groups.flat().map((row) => row.label)).toEqual([
    'stories.menu.mute',
    'stories.menu.report',
  ]);
  expect(api.post).toHaveBeenCalledWith('/stories/mutes/person%2Fa', undefined, {
    signal: controller.signal,
  });
  expect(client.getQueryData(tray)).toEqual([group(viewer)]);
  expect(client.getQueryData(viewerQueryKeys.profileStories(viewer, owner))).toEqual([
    group(owner),
  ]);
  expect(toast).toHaveBeenCalledWith('stories.muted', { type: 'success' });
  expect(close).toHaveBeenCalledTimes(1);
});

it('uses the shared report form with the story title and the actual story id', async () => {
  choose('stories.menu.report');
  visitSheet((tree) => {
    const form = tree.findByType(ReportModal).props;
    expect(form.title).toBe('stories.menu.report');
    form.onSubmit(['spam'], 'Details');
    form.onClose();
  });
  await showStoryMenu(target('b'), close);
  expect(api.post).toHaveBeenCalledWith(
    '/reports',
    {
      reportedType: 'story',
      reportedId: item.id,
      categories: ['spam'],
      details: 'Details',
    },
    { signal: controller.signal },
  );
  expect(dismiss).toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith('report.thankYou', { type: 'success' });
});

it('drops a cancelled report, treats 409 as already filed and propagates other errors', async () => {
  choose('stories.menu.report');
  visitSheet((tree) => tree.findByType(ReportModal).props.onClose());
  await showStoryMenu(target('b'), close);
  expect(api.post).not.toHaveBeenCalled();
  api.post.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
  await reportStory(target('b'), ['spam']);
  api.post.mockRejectedValueOnce(new Error('Network'));
  await expect(reportStory(target('b'), ['spam'])).rejects.toThrow('Network');
});

it('opens viewers only for the author and ignores links after the session ends', async () => {
  await showStoryViewers(target('other'));
  expect(sheet).not.toHaveBeenCalled();
  visitSheet((tree) => {
    tree.findByType(StoryViewers).props.onProfile('/@person');
    controller.abort();
  });
  expect(await showStoryViewers(target())).toBeUndefined();
  expect(dismiss).toHaveBeenCalledTimes(1);
});

it('limits a successful like to existing matching reels for this author and reader', async () => {
  seed('author', [sibling, item]);
  const rooms = [{ id: 'talk', people: ['host'], title: 'A live room', count: 1 }];
  client.setQueryData(viewerQueryKeys.storyRooms(viewer), rooms);
  const protectedKeys = [
    viewerQueryKeys.storyLink(viewer, 'stranger'),
    viewerQueryKeys.storyLink('another', item.id),
    viewerQueryKeys.storyTray(null),
  ];
  for (const key of protectedKeys) client.setQueryData(key, [group('different')]);
  await setStoryLiked(target('author'), true);
  for (const key of [
    tray,
    viewerQueryKeys.profileStories(viewer, 'author'),
    viewerQueryKeys.storyLink(viewer, sibling.id),
  ]) {
    expect(client.getQueryData(key)).toEqual([
      group('author', [sibling, { ...item, liked: true }]),
    ]);
  }
  for (const key of protectedKeys) expect(client.getQueryData(key)).toEqual([group('different')]);
  expect(client.getQueryData(viewerQueryKeys.storyRooms(viewer))).toBe(rooms);
  expect(client.getQueryData(viewerQueryKeys.storyLink(viewer, 'never-opened'))).toBeUndefined();
});

it('keeps the reveal locked on mismatched, denied and late server data', async () => {
  const locked = { ...item, revealed: false };
  seed('author', [locked]);
  const action = { ...target('author'), item: locked };
  for (const data of [
    { story: { ...sibling, revealed: true } },
    { story: { ...item, revealed: true }, reel: group('another') },
    { story: { ...item, revealed: false, url: 'invalid' } },
  ]) {
    api.get.mockResolvedValueOnce({ data });
    await refreshReveal(action);
  }
  api.get.mockResolvedValueOnce({ data: { story: { ...item, revealed: true } } });
  const pending = refreshReveal(action);
  controller.abort();
  await pending;
  expect(client.getQueryData(tray)).toEqual([group('author', [locked])]);
  await showStoryMenu(target('author'), close);
  expect(menu).not.toHaveBeenCalled();
});

it('keeps an older tray read from restoring a deleted story without cancelling unrelated reels', async () => {
  seed(viewer);
  const other = viewerQueryKeys.storyLink(viewer, 'separate');
  client.setQueryData(other, [group('different')]);
  let release!: (data: StoryTrayUser[]) => void;
  const response = new Promise<StoryTrayUser[]>((resolve) => {
    release = resolve;
  });
  const signals: AbortSignal[] = [];
  const refresh = (queryKey: readonly string[]) =>
    client.fetchQuery({
      queryKey,
      queryFn: ({ signal }) => {
        signals.push(signal);
        return response;
      },
    });
  const pending = Promise.allSettled([refresh(tray), refresh(other)]);
  choose('stories.menu.delete');
  confirm.mockResolvedValue(true);
  await showStoryMenu(target(), close);
  release([group(viewer)]);
  await pending;
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  expect(client.getQueryData(tray)).toEqual([]);
  expect(client.getQueryData(other)).toEqual([group(viewer)]);
});
