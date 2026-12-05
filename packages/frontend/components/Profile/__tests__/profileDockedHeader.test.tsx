import 'react-native-gesture-handler/jestSetup';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { drawScreen } from '@oxy.so/bloom-language/screen-host';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// The first draw compiles the module's .bloom files: give it room.
jest.setTimeout(30_000);

// MentionProfile's screen (the profile on Android) as a screen: its header is ProfilePageHeader's,
// the name revealed once the tab strip docks under it (RN's `titleReveal="onDock"`), with Back and
// the toolbar on that header.

let federated = false;
const user = {
  id: 'u1',
  username: 'nate',
  name: { displayName: 'Nate' },
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 1, following: 1 },
};

function answer(path: string): unknown {
  if (path === '/profile/by-handle')
    return {
      profile: federated
        ? { ...user, username: 'nate@example.social', isFederated: true, type: 'federated' }
        : user,
    };
  if (path.startsWith('/profile/design/')) return { data: { postsCount: 0 } };
  if (path === '/feed/mtn') return { data: { items: [], nextCursor: null } };
  return {};
}

beforeEach(() => {
  federated = false;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    return new Response(JSON.stringify(answer(path)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

async function draw(props: Record<string, unknown> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <GestureHandlerRootView>
        {drawScreen(
          ProfileScreen({
            username: '@nate',
            row: (p: { id: string }) => <Text>{p.id}</Text>,
            ...props,
          } as Parameters<typeof ProfileScreen>[0]) as never,
          { throughViews: true },
        )}
      </GestureHandlerRootView>,
    );
  });
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  return tree;
}

const withProp = (tree: TestRenderer.ReactTestRenderer, name: string, value: unknown) =>
  tree.root.findAll((n) => n.props[name] === value);

describe("the profile's header", () => {
  it('reveals the name once the strip docks, bold', async () => {
    const tree = await draw();
    const headers = withProp(tree, 'titleReveal', 'onDock');
    expect(headers.length).toBeGreaterThan(0);
    const title = headers[0].findAll(
      (n) => n.props.children === 'Nate' && typeof n.type !== 'string',
    );
    expect(title.length).toBeGreaterThan(0);
    // RN's docked UserName: 15 bold (`styles.name`), not the headline's 16.
    const styles = headers[0]
      .findAll((n) => n.props.children === 'Nate' && typeof n.type === 'string')
      .map((n) => n.props.style);
    expect(styles).toContainEqual(expect.objectContaining({ fontSize: 15, fontWeight: '700' }));
  });

  it("draws a federated account's docked name with no fediverse mark, as RN's", async () => {
    federated = true;
    const tree = await draw();
    const headers = withProp(tree, 'titleReveal', 'onDock');
    expect(headers.length).toBeGreaterThan(0);
    // Bloom draws `.fediverse` as the remix glyph RiFediverseLine.
    const typeName = (m: TestRenderer.ReactTestInstance) =>
      typeof m.type === 'string'
        ? m.type
        : ((m.type as { displayName?: string }).displayName ?? m.type.name ?? '');
    const fediverse = (n: TestRenderer.ReactTestInstance) =>
      n.findAll((m) => typeName(m) === 'RiFediverseLine');
    // The summary's name keeps its mark; the docked header's has none.
    expect(fediverse(tree.root).length).toBeGreaterThan(0);
    expect(fediverse(headers[0])).toHaveLength(0);
  });

  it("offers Back and Ask Alia on another's profile", async () => {
    const onBack = jest.fn();
    const tree = await draw({ onBack, viewerId: 'someone-else' });
    const header = withProp(tree, 'titleReveal', 'onDock')[0];
    expect(typeof header.props.onBack).toBe('function');
    header.props.onBack();
    expect(onBack).toHaveBeenCalled();
    expect(
      header.findAll((n) => n.props.accessibilityLabel === 'Ask Alia about @nate').length,
    ).toBeGreaterThan(0);
  });
});
