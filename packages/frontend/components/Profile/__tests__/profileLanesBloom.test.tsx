import 'react-native-gesture-handler/jestSetup';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// The publisher's lanes in MentionProfile's strip, as Android draws it (no host routes): read with
// the screen's own client, spliced after Posts, and a lane's tab switched in place, its posts read
// by the lane's own feed (`lane|<id>`). @oxy's Changelog is one such lane, which React Native
// shows signed out.

const user = {
  id: 'u1',
  username: 'oxy',
  name: { displayName: 'Oxy' },
  kind: 'personal',
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 12, following: 3 },
};

let lanes: unknown = { data: [{ id: 'L1', name: 'Changelog' }] };
let federated = false;
const descriptors: string[] = [];
const paths: string[] = [];

const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  descriptors.length = 0;
  paths.length = 0;
  lanes = { data: [{ id: 'L1', name: 'Changelog' }] };
  federated = false;
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    paths.push(url.pathname);
    let body: unknown = {};
    if (url.pathname === '/profile/by-handle')
      body = { profile: federated ? { ...user, isFederated: true, type: 'federated' } : user };
    else if (url.pathname === '/feed/mtn') {
      descriptors.push(url.searchParams.get('descriptor') ?? '');
      body = { data: { items: [], nextCursor: null } };
    } else if (url.pathname === '/lanes') {
      if (url.searchParams.get('ownerId') !== 'u1') body = { data: [] };
      else body = lanes;
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

async function settle() {
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
}

type Props = Parameters<typeof ProfileScreen>[0];

async function draw(props: Partial<Props> = {}) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <GestureHandlerRootView>
        {toElement(
          ProfileScreen({
            username: '@oxy',
            row: (p: { id: string }) => <Text>{p.id}</Text>,
            ...props,
          } as Props),
        )}
      </GestureHandlerRootView>,
    );
  });
  mounted.push(tree);
  await settle();
  return tree;
}

const strip = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.find((n) => typeof n.props.onValueChange === 'function' && 'value' in n.props);

const labels = (node: TestRenderer.ReactTestInstance) =>
  node.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string);

describe("ProfileScreen.bloom's lane tabs", () => {
  it("splices the publisher's lanes after Posts, and no Lanes tab without a manager", async () => {
    const tree = await draw();
    expect(paths).toContain('/lanes');
    const texts = labels(strip(tree));
    const posts = texts.indexOf('Posts');
    expect(posts).toBeGreaterThanOrEqual(0);
    expect(texts.indexOf('Changelog')).toBeGreaterThan(posts);
    expect(texts.indexOf('Replies')).toBeGreaterThan(texts.indexOf('Changelog'));
    expect(texts).not.toContain('Lanes');
  });

  it("switches a lane's tab in place and reads the lane's own feed", async () => {
    const tree = await draw();
    descriptors.length = 0;
    await act(async () => strip(tree).props.onValueChange('lane:L1'));
    await settle();
    expect(descriptors).toContain('lane|L1');
    expect(strip(tree).props.value).toBe('lane:L1');
  });

  it('opens on the lane its route names', async () => {
    await draw({ laneId: 'L1' } as Partial<Props>);
    expect(descriptors).toContain('lane|L1');
  });

  it('draws no lane tabs when the read fails or the account is federated', async () => {
    lanes = { error: 'nope' };
    let tree = await draw();
    expect(labels(strip(tree))).not.toContain('Changelog');
    act(() => {
      for (const t of mounted.splice(0)) t.unmount();
    });
    federated = true;
    lanes = { data: [{ id: 'L1', name: 'Changelog' }] };
    paths.length = 0;
    tree = await draw();
    expect(paths).not.toContain('/lanes');
    expect(labels(strip(tree))).not.toContain('Changelog');
  });
});
