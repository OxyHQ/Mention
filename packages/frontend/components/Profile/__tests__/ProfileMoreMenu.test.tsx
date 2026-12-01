import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { DropdownMenuItem } from '@oxy.so/bloom/dropdown-menu';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileMoreMenu, type ProfileMoreMenuProps } from '../ProfileMoreMenu.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language';

/**
 * Which rows the profile "…" menu offers, and whether it exists at all.
 *
 * Signed out, every shared row (lists, starter packs, mute, block, report) is a
 * write on the viewer's own account and could only answer 401 (#1126), so none
 * is offered — and with nothing left, the menu renders nothing so neither
 * profile screen renders a "…" that opens an empty menu.
 */

let mockAuth = { canUsePrivateApi: true, oxyServices: { blockUser: jest.fn() } };
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));

jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { error: '#f00' } }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The sheets the rows open are never rendered here; stubbing them keeps their
// service graphs out of the test.
jest.mock('@/utils/sheet', () => ({ presentSheet: jest.fn() }));
jest.mock('@/components/report/ReportModal.bloom', () => {
  // `ReportModal`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ReportModal: () => null }))() as Record<string, unknown>;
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
  return { ...mod, ReportModal: asView(mod.ReportModal) };
});
jest.mock('@/components/Lists/AddToListSheet', () => ({ AddToListSheet: () => null }));
jest.mock('@/components/AddToStarterPackSheet', () => ({ AddToStarterPackSheet: () => null }));
jest.mock('@/services/muteService', () => ({ muteService: { muteUser: jest.fn() } }));
jest.mock('@/services/privacyService', () => ({ refreshPrivacyLists: jest.fn() }));
jest.mock('@/services/reportService', () => ({ reportService: { reportUser: jest.fn() } }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));

const profileData = { id: 'u1', username: 'ana' } as ProfileData;
const channelSettings = <DropdownMenuItem>Channel settings</DropdownMenuItem>;

/** The labels of the menu's rows, or `null` when the component renders nothing. */
async function render(props: Omit<ProfileMoreMenuProps, 'profileData' | 'children'>) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      toElement(ProfileMoreMenu({ children: Embed(<Text>more</Text>), profileData, ...props })),
    );
  });
  if (renderer.toJSON() === null) return null;
  return renderer.root
    .findAll((node) => node.type === Text && node.props.accessibilityRole === 'menuitem')
    .map((node) => String(node.props.children));
}

beforeEach(() => {
  mockAuth = { canUsePrivateApi: true, oxyServices: { blockUser: jest.fn() } };
});

describe('ProfileMoreMenu', () => {
  it("offers a signed-in reader lists, starter packs, mute, block and report on someone else's profile", async () => {
    expect(await render({ viewerOperatesAccount: false })).toEqual([
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
      'profile.muteUser',
      'profile.blockUser',
      'profile.reportUser',
    ]);
  });

  it('keeps curation but withholds mute, block and report from an operator', async () => {
    expect(await render({ viewerOperatesAccount: true, leadingItems: channelSettings })).toEqual([
      'Channel settings',
      'lists.addTo.menuItem',
      'starterPacks.addTo.menuItem',
    ]);
  });

  it('gives a signed-out reader no menu at all', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    expect(await render({ viewerOperatesAccount: false })).toBeNull();
  });

  it('signed out, keeps only rows the caller supplied, never the viewer-account ones', async () => {
    mockAuth = { ...mockAuth, canUsePrivateApi: false };
    expect(await render({ viewerOperatesAccount: false, leadingItems: channelSettings })).toEqual([
      'Channel settings',
    ]);
  });
});
