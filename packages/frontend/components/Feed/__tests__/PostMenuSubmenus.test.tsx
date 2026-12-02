import TestRenderer, { act } from 'react-test-renderer';
import type { HydratedPost } from '@mention/shared-types';
import { PostLaneSubmenu, PostReplySettingsSubmenu } from '../PostMenuSubmenus.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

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
jest.mock('@/hooks/usePublisherLanes', () => ({
  usePublisherLanes: () => ({ lanes: [{ id: 'l2', name: 'Dev notes' }], isLoading: false }),
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenuItem: 'DropdownMenuItem',
  DropdownMenuRadioGroup: 'DropdownMenuRadioGroup',
  DropdownMenuRadioItem: 'DropdownMenuRadioItem',
  DropdownMenuSeparator: 'DropdownMenuSeparator',
}));
jest.mock('@/components/Compose/ReplySettingsMenuItems.bloom', () => {
  // `ReplySettingsMenuItems`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    ReplySettingsMenuItems: 'ReplySettingsMenuItems',
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, ReplySettingsMenuItems: asView(mod.ReplySettingsMenuItems) };
});

const post = { id: 'p1', metadata: { replyPermission: ['anyone'] } } as unknown as HydratedPost;

function render(element: React.ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

beforeEach(() => jest.clearAllMocks());

it('saves reply settings as they change, and says when one is refused', async () => {
  const tree = render(toElement(PostReplySettingsSubmenu({ post })));
  const items = () => tree.root.findByType('ReplySettingsMenuItems' as never).props;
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

it('lists "No lane" and each of the author\'s lanes by name', () => {
  const tree = render(toElement(PostLaneSubmenu({ post })));
  const rows = tree.root
    .findAllByType('DropdownMenuRadioItem' as never)
    .map((row) => [row.props.value, row.props.children]);
  expect(rows).toEqual([
    ['', 'lanes.picker.none'],
    ['l2', 'Dev notes'],
  ]);
});

it('moves the post to the chosen lane, or off every lane, and says when it fails', async () => {
  const tree = render(toElement(PostLaneSubmenu({ post })));
  const group = () => tree.root.findByType('DropdownMenuRadioGroup' as never).props;

  await act(() => group().onValueChange('l2'));
  expect(mockSetLane).toHaveBeenCalledWith('p1', 'l2');
  expect(mockUpdate).toHaveBeenCalled();

  mockSetLane.mockRejectedValueOnce(new Error('no'));
  await act(() => group().onValueChange(''));
  expect(mockSetLane).toHaveBeenLastCalledWith('p1', null);
  expect(mockToast).toHaveBeenCalledWith('lanes.postActions.moveFailed', { type: 'error' });
});
