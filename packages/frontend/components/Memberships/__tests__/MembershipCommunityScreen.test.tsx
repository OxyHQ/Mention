import { Button } from '@oxy.so/bloom/button';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text as MockText } from 'react-native';
import type { MembershipLandingResponse } from '@mention/shared-types';
import { waitUntil } from '@/test-support/waitUntil';

let mockViewer = 'viewer-a';
let mockFocused = true;
let mockPrivateApi = true;
const mockService = {
  landing: jest.fn(),
  content: jest.fn(),
  readContent: jest.fn(),
  leave: jest.fn(),
  badge: jest.fn(),
  join: jest.fn(),
};
jest.mock('@/services/membershipsService', () => ({
  membershipsService: {
    landing: (...args: unknown[]) => mockService.landing(...args),
    content: (...args: unknown[]) => mockService.content(...args),
    readContent: (...args: unknown[]) => mockService.readContent(...args),
    leave: (...args: unknown[]) => mockService.leave(...args),
    badge: (...args: unknown[]) => mockService.badge(...args),
    join: (...args: unknown[]) => mockService.join(...args),
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: mockViewer }, canUsePrivateApi: mockPrivateApi }),
}));
jest.mock('@/lib/navigation/router', () => ({
  useIsFocused: () => mockFocused,
  useLocalSearchParams: () => ({ id: 'community' }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/card', () => ({ Card: 'Card' }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextField: 'TextField', TextFieldInput: 'Input' }));
jest.mock('@oxy.so/bloom/textarea', () => ({ Textarea: 'Textarea' }));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `ListSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ListSkeleton: () => null }))() as Record<string, unknown>;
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
  return { ...mod, ListSkeleton: asView(mod.ListSkeleton) };
});
jest.mock('@/components/common/EmptyState.bloom', () => {
  // Mention's EmptyState is a .bloom view: a .bloom importer calls it, a TS one draws it. Either way
  // the stand-in is an element of its own type (`findByType(EmptyState)`) drawing the host `EmptyState`.
  const React = require('react');
  function EmptyState(props: Record<string, unknown>): unknown {
    return props.__drawn
      ? React.createElement('EmptyState', props)
      : React.createElement(EmptyState, { ...props, __drawn: true });
  }
  return { EmptyState };
});
jest.mock('@/components/common/SignInRequired.bloom', () => {
  // `SignInRequired`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ SignInRequired: () => null }))() as Record<string, unknown>;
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
  return { ...mod, SignInRequired: asView(mod.SignInRequired) };
});
jest.mock('@/components/Memberships/MembershipComposer.bloom', () => {
  // `MembershipComposer`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    MembershipComposer: () => null,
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
  return { ...mod, MembershipComposer: asView(mod.MembershipComposer) };
});
jest.mock('@/components/Memberships/MembershipTierEditor.bloom', () => {
  // `MembershipTierEditor`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    MembershipTierEditor: () => null,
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
  return { ...mod, MembershipTierEditor: asView(mod.MembershipTierEditor) };
});
jest.mock('@/components/Memberships/MembershipDirectory.bloom', () => {
  // `MembershipDirectory`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    MembershipDirectory: () => null,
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
  return { ...mod, MembershipDirectory: asView(mod.MembershipDirectory) };
});
jest.mock('@/components/Memberships/MembershipContentCard.bloom', () => {
  // `MembershipContentCard`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    MembershipContentCard: ({ content }: { content: { body: string } }) => (
      <MockText>{content.body}</MockText>
    ),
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
  return { ...mod, MembershipContentCard: asView(mod.MembershipContentCard) };
});
jest.mock('@/utils/alerts', () => ({ confirmDestructive: async () => true }));
import Screen from '../../../app/(app)/memberships/[id]';
import { membershipKeys } from '../membershipQueries';

const active: MembershipLandingResponse = {
  community: {
    id: 'community',
    ownerOxyUserId: 'owner',
    slug: 'community',
    name: 'Community',
    description: 'Public description',
    visibility: 'public',
    status: 'active',
    createdAt: '',
    updatedAt: '',
  },
  membership: {
    id: 'm',
    communityId: 'community',
    tierId: 't',
    state: 'active',
    publicBadge: false,
    startedAt: '',
    cancelledAt: null,
    accessEndsAt: null,
  },
  tiers: [],
  viewerBenefits: ['content_read', 'discussion_write', 'polls_vote', 'media_download'],
  canManage: false,
  paidSubscriptionsAvailable: false,
};
let client: QueryClient;
let tree: TestRenderer.ReactTestRenderer | undefined;
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};
const render = () => (
  <QueryClientProvider client={client}>
    <Screen />
  </QueryClientProvider>
);
const text = () => JSON.stringify(tree?.toJSON());
beforeEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  mockViewer = 'viewer-a';
  mockPrivateApi = true;
  mockFocused = true;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mockService.landing.mockResolvedValue(active);
  mockService.content.mockResolvedValue({
    items: [{ id: 'post', body: 'PRIVATE BODY A' }],
    nextCursor: null,
  });
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  tree = undefined;
});
async function mount() {
  await act(async () => {
    tree = TestRenderer.create(render());
  });
  await settle();
  await settle();
}
it('never requests a protected page for a nonmember', async () => {
  mockService.landing.mockResolvedValue({ ...active, membership: null });
  await mount();
  expect(mockService.content).not.toHaveBeenCalled();
  expect(text()).not.toContain('PRIVATE BODY A');
});
it('stops loading member content when the cursor cycles', async () => {
  mockService.content.mockImplementation(async (_id, cursor) => ({
    items: [],
    nextCursor: cursor === undefined ? 'first' : cursor === 'first' ? 'second' : 'first',
  }));
  await mount();
  const more = () =>
    tree?.root.findAllByType(Button).find((entry) => entry.props.children === 'Load more');
  await waitUntil(() => Boolean(more()), 'first member content page');
  await act(async () => more()?.props.onPress());
  await waitUntil(
    () => mockService.content.mock.calls.length === 2 && Boolean(more()) && !more()?.props.loading,
    'second member content page',
  );
  await act(async () => more()?.props.onPress());
  await waitUntil(
    () => mockService.content.mock.calls.length === 3 && !more(),
    'cyclic member content cursor ends pagination',
  );
  expect(mockService.content.mock.calls.map((args) => args[1])).toEqual([
    undefined,
    'first',
    'second',
  ]);
});
it('hides the previous viewer body immediately on account change and denies the new viewer', async () => {
  await mount();
  expect(text()).toContain('PRIVATE BODY A');
  const reads = mockService.content.mock.calls.length;
  mockService.landing.mockResolvedValue({ ...active, membership: null });
  mockViewer = 'viewer-b';
  act(() => tree?.update(render()));
  expect(text()).not.toContain('PRIVATE BODY A');
  await settle();
  expect(mockService.content).toHaveBeenCalledTimes(reads);
});
it('hides protected content while a leave request is still pending and drops cached pages', async () => {
  await mount();
  expect(text()).toContain('PRIVATE BODY A');
  let finish: (() => void) | undefined;
  mockService.leave.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const button = tree?.root
    .findAllByType(Button)
    .find((entry) => entry.props.children === 'Leave community');
  if (!button) throw new Error('Leave action missing');
  await act(async () => {
    button.props.onPress();
  });
  expect(text()).not.toContain('PRIVATE BODY A');
  expect(client.getQueryData(membershipKeys.content('viewer-a', 'community'))).toBeUndefined();
  mockService.landing.mockResolvedValue({ ...active, membership: null });
  if (!finish) throw new Error('Leave request missing');
  await act(async () => {
    finish?.();
  });
  await settle();
  expect(text()).not.toContain('PRIVATE BODY A');
});
it('never shows cached protected data when a refetch denies access', async () => {
  await mount();
  expect(text()).toContain('PRIVATE BODY A');
  mockService.content.mockRejectedValue(new Error('Access revoked'));
  await act(async () => {
    await client.invalidateQueries({ queryKey: membershipKeys.content('viewer-a', 'community') });
  });
  await settle();
  expect(text()).not.toContain('PRIVATE BODY A');
});

it('fails closed before any protected request when community entitlement lookup fails', async () => {
  mockService.landing.mockRejectedValue(new Error('Entitlement service unavailable'));
  await mount();
  expect(text()).toContain('Community unavailable');
  expect(text()).not.toContain('PRIVATE BODY A');
  expect(mockService.content).not.toHaveBeenCalled();
  expect(mockService.readContent).not.toHaveBeenCalled();
});

it('withholds a previously visible body when refreshing the landing denies entitlement', async () => {
  await mount();
  expect(text()).toContain('PRIVATE BODY A');
  const reads = mockService.content.mock.calls.length;
  mockService.landing.mockRejectedValue(new Error('Community access revoked'));
  await act(async () => {
    await client.invalidateQueries({
      queryKey: membershipKeys.landing('viewer-a', 'community', true),
    });
  });
  await settle();
  expect(text()).toContain('Community unavailable');
  expect(text()).not.toContain('PRIVATE BODY A');
  expect(mockService.content).toHaveBeenCalledTimes(reads);
});

it('hides retained private content when unfocused and rechecks entitlement on returning', async () => {
  await mount();
  expect(text()).toContain('PRIVATE BODY A');
  const reads = mockService.content.mock.calls.length;
  mockFocused = false;
  act(() => tree?.update(render()));
  expect(text()).not.toContain('PRIVATE BODY A');
  mockService.landing.mockResolvedValue({ ...active, membership: null });
  mockFocused = true;
  act(() => tree?.update(render()));
  expect(text()).not.toContain('PRIVATE BODY A');
  await settle();
  await settle();
  expect(text()).not.toContain('PRIVATE BODY A');
  expect(mockService.content).toHaveBeenCalledTimes(reads);
});

const disclosedTier = {
  id: 'reader-tier',
  communityId: 'community',
  name: 'Reader pass',
  description: 'Read updates and vote on community decisions.',
  kind: 'free' as const,
  status: 'active' as const,
  benefits: ['content_read', 'polls_vote'] as const,
};
const publicLanding = () => ({
  ...active,
  membership: null,
  tiers: [
    { ...disclosedTier, benefits: [...disclosedTier.benefits] },
    {
      ...disclosedTier,
      id: 'paid-draft',
      name: 'Unpublished paid plan',
      kind: 'paid',
      status: 'draft',
    },
    { ...disclosedTier, id: 'old-tier', name: 'Retired reader tier', status: 'retired' },
  ],
});
it('shows the free tier and only its actual benefits before the member deliberately joins it', async () => {
  mockService.landing.mockResolvedValue(publicLanding());
  await mount();
  expect(text()).toContain('Reader pass');
  expect(text()).toContain(disclosedTier.description);
  expect(text()).toContain('Free memberships are available. Paid subscriptions are not enabled.');
  expect(text()).toContain('Read member content');
  expect(text()).toContain('Vote in polls');
  expect(text()).not.toContain('Participate in discussions');
  expect(text()).not.toContain('Download private files');
  expect(text()).not.toContain('Unpublished paid plan');
  expect(text()).not.toContain('Retired reader tier');
  expect(mockService.join).not.toHaveBeenCalled();
  const join = tree?.root
    .findAllByType(Button)
    .find((button) => button.props.children === 'Join free');
  expect(join).toBeDefined();
  await act(async () => {
    await join?.props.onPress();
  });
  expect(mockService.join).toHaveBeenCalledWith('community', 'reader-tier');
  expect(mockService.content).not.toHaveBeenCalled();
});
it('shows the same public free offer before sign-in without enabling a membership mutation', async () => {
  mockPrivateApi = false;
  mockService.landing.mockResolvedValue(publicLanding());
  await mount();
  expect(text()).toContain('Reader pass');
  expect(text()).toContain('Read member content');
  expect(text()).not.toContain('Unpublished paid plan');
  expect(
    tree?.root.findAllByType(Button).some((button) => button.props.children === 'Join free'),
  ).toBe(false);
  expect(mockService.join).not.toHaveBeenCalled();
  expect(mockService.content).not.toHaveBeenCalled();
});
