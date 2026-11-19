import TestRenderer, { act } from 'react-test-renderer';
import type { TFunction } from 'i18next';
import type { HydratedPost } from '@mention/shared-types';
import { postLaneRows, postReplySettingsRows } from '../PostMenuSubmenus';

const mockUpdate = jest.fn();
jest.mock('@/stores/postsStore', () => ({
  usePostsStore: { getState: () => ({ updatePostEverywhere: mockUpdate }) },
}));
const mockSave = jest.fn(async (_id: string, _patch: object) => true);
jest.mock('../postSettings', () => ({
  savePostSettings: (id: string, patch: object) => mockSave(id, patch),
}));
const mockSetLane = jest.fn(async (_id: string, _lane: string | null) => null);
jest.mock('@/services/lanesService', () => ({
  lanesService: { setPostLane: (id: string, lane: string | null) => mockSetLane(id, lane) },
}));
jest.mock('@/stores/laneInvalidation', () => ({ noteLaneListsChanged: jest.fn() }));
const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenuItem: 'DropdownMenuItem',
  DropdownMenuRadioGroup: 'DropdownMenuRadioGroup',
  DropdownMenuRadioItem: 'DropdownMenuRadioItem',
  DropdownMenuSeparator: 'DropdownMenuSeparator',
}));
jest.mock('@/components/Compose/ReplySettingsMenuItems', () => ({
  replySettingsMenuRows: (props: object) =>
    require('react').createElement('ReplySettingsMenuRows', props),
}));

const post = { id: 'p1', metadata: { replyPermission: ['anyone'] } } as unknown as HydratedPost;
const t = ((key: string) => key) as unknown as TFunction;
const router = { push: jest.fn() } as unknown as Parameters<typeof postLaneRows>[3];

function render(element: React.ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

beforeEach(() => jest.clearAllMocks());

it('saves reply settings as they change, and says when one is refused', async () => {
  const tree = render(postReplySettingsRows(post, t));
  const items = () => tree.root.findByType('ReplySettingsMenuRows' as never).props;
  expect(items().replyPermission).toEqual(['anyone']);

  await act(() => items().onReplyPermissionChange(['followers']));
  expect(mockSave).toHaveBeenCalledWith('p1', { replyPermission: ['followers'] });
  expect(mockToast).not.toHaveBeenCalled();

  mockSave.mockResolvedValueOnce(false);
  await act(() => items().onQuotesDisabledChange(true));
  expect(mockSave).toHaveBeenLastCalledWith('p1', { quotesDisabled: true });
  expect(mockToast).toHaveBeenCalledWith('postActions.failedToUpdateQuoteSettings', {
    type: 'error',
  });
});

it('moves the post to the chosen lane, or off every lane, and says when it fails', async () => {
  const lanes = { lanes: [{ id: 'l2', name: 'Dev notes' }], isLoading: false } as never;
  const tree = render(postLaneRows(post, lanes, t, router));
  const group = () => tree.root.findByType('DropdownMenuRadioGroup' as never).props;

  await act(() => group().onValueChange('l2'));
  expect(mockSetLane).toHaveBeenCalledWith('p1', 'l2');
  expect(mockUpdate).toHaveBeenCalled();

  mockSetLane.mockRejectedValueOnce(new Error('no'));
  await act(() => group().onValueChange(''));
  expect(mockSetLane).toHaveBeenLastCalledWith('p1', null);
  expect(mockToast).toHaveBeenCalledWith('lanes.postActions.moveFailed', { type: 'error' });
});
