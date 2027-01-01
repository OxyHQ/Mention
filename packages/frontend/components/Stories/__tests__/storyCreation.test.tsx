import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { HydratedPost } from '@mention/shared-types/post';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { buildMenuGroups } from '@/components/common/actionMenuGroups';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { presentCancelableSheet } from '@/utils/sheet';
import { storyCreation } from '../storyCreation';
import { storyCreation as webCreation } from '../storyCreation.web';

jest.mock('@/lib/i18n', () => ({ t: (key: string) => key }));
jest.mock('@oxy.so/bloom/icons/OxySendPlane', () => ({ OxySendPlane: () => null }));
jest.mock('@oxy.so/bloom/icons/OxyAdd', () => ({ OxyAdd: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@/components/common/ActionMenu', () => ({ showCancelableActionMenu: jest.fn() }));
jest.mock('@/utils/sheet', () => ({ presentCancelableSheet: jest.fn() }));
const mockComposer = jest.fn((_props: unknown) => null);
jest.mock('../StoryComposer', () => ({ __esModule: true, default: mockComposer }));

const post = { id: 'post', metadata: { visibility: 'public' } } as HydratedPost;
const menu = jest.mocked(showCancelableActionMenu);
const sheet = jest.mocked(presentCancelableSheet);

beforeEach(() => {
  jest.clearAllMocks();
  signInAs('creator');
});
afterEach(() => {
  signOutForTests();
});

it('keeps the web reader and inactive accounts out of the authoring flow', () => {
  expect(webCreation).toBeNull();
  storyCreation.open('someone-else');
  storyCreation.open('creator', {
    ...post,
    metadata: { ...post.metadata, visibility: 'private' },
  } as HydratedPost);
  expect(sheet).not.toHaveBeenCalled();
});

it('presents the selected post on its own sheet and cancels it at account switch', async () => {
  const send = jest.fn();
  storyCreation.offerShare('creator', post, send);
  const [options] = menu.mock.calls[0];
  const [actions] = buildMenuGroups(options.groups, () => options.onClosed?.(), options.signal);
  expect(actions.map((action) => action.label)).toEqual([
    'videos.sendInAllo',
    'stories.addToStory',
  ]);
  actions[1].onPress();
  expect(send).not.toHaveBeenCalled();
  const [render, request] = sheet.mock.calls[0];
  expect(request.label).toBe('stories.create.title');
  expect(request.header).toEqual({ title: 'stories.create.title', largeTitle: false });
  expect(request.dismissOnBack).toBe(false);
  expect(request.dismissOnBackdrop).toBe(false);
  const controls = { dismiss: jest.fn(), present: jest.fn() };
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    const element = render(controls);
    if (!isValidElement(element)) throw new Error('The story surface did not mount');
    tree = TestRenderer.create(element);
  });
  expect(mockComposer.mock.calls[0][0]).toMatchObject({
    viewer: 'creator',
    post,
    signal: request.signal,
  });
  expect(request.signal.aborted).toBe(false);
  signInAs('another-account');
  expect(request.signal.aborted).toBe(true);
  act(() => tree.unmount());
});

it('preserves direct Allo delivery and drops the whole menu when its owner leaves', () => {
  const send = jest.fn();
  storyCreation.offerShare('creator', post, send);
  const [first] = menu.mock.calls[0];
  buildMenuGroups(first.groups, () => first.onClosed?.(), first.signal)[0][0].onPress();
  expect(send).toHaveBeenCalledTimes(1);
  storyCreation.offerShare('creator', post, send);
  const [next] = menu.mock.calls[1];
  const [actions] = buildMenuGroups(next.groups, () => next.onClosed?.(), next.signal);
  signInAs('another-account');
  actions[0].onPress();
  actions[1].onPress();
  expect(next.signal.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(sheet).not.toHaveBeenCalled();
});
