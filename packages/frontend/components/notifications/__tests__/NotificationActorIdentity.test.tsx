import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import type { GroupedNotification } from '@/utils/groupNotifications';
import type { TRawNotification } from '@/types/validation';

/**
 * A grouped notification names several people, and all of them follow a profile
 * edit — not just the first.
 *
 * The row resolves `actors[0]` reactively through the user cache, so the primary
 * was always going to pick an edit up. Every OTHER actor is resolved by a
 * non-reactive `getQueryData` read inside a memo keyed on the primary, so
 * editing a grouped actor who is not first changed nothing that memo watches and
 * the row kept the picture the notification arrived with.
 *
 * These deliberately give the row NO cache entry for anybody. That is the
 * sharper case: it proves the overlay itself carries the correction rather than
 * the row happening to re-read a cache somebody else had already fixed, and it
 * is real — a grouped actor the screen never prewarmed has no entry to read.
 */

// Keep the renderer boundary isolated; the account policy has its own contract tests.
jest.mock('@oxy.so/bloom/agent-avatar', () => ({
  parseAvatarCharacter: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).parseAvatarCharacter,
  avatarCharacterInColor: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).avatarCharacterInColor,
  useAvatarRendererCapabilities: () => ({ sharedLiveRendering: false }),
}));

// The real `User` the row reads, and a write that stores nothing: the row is
// given no held copy of anybody (see above), even by the edit itself.
jest.mock('@oxy.so/services/ui/client', () => ({
  ...require('@/test-support/oxyUsers').oxyUsers,
  storeUsers: jest.fn(),
  useAuth: () => ({ user: { id: 'viewer-1' } }),
}));
jest.mock('@/services/feedService', () => ({ feedService: {} }));
jest.mock('@/stores/postsStore', () => ({
  usePostsStore: (selector: (state: unknown) => unknown) => selector({ cachePosts: jest.fn() }),
}));
jest.mock('@/hooks/useStorePost', () => ({ useStorePost: () => null }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-image', () => {
  const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Image: () => <RNView /> };
});

/** Reports the source it was handed, so the assertion reads the real value. */
jest.mock('@oxy.so/bloom/avatar', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Avatar: ({ source }: { source?: string | null }) => (
      <RNText testID="strip-avatar">{source ?? ''}</RNText>
    ),
  };
});
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/icons', () => ({
  RiCheckboxCircleFill: () => null,
  RiCloseCircleLine: () => null,
}));
jest.mock('@oxy.so/bloom/subtle-hover', () => ({ SubtleHover: () => null }));
// The row paints the surface it landed on. Bloom's `styles` subpath ships
// untranspiled ESM, so it is stubbed here like every other Bloom subpath in
// this file; the colour only has to be a colour.
jest.mock('@oxy.so/bloom/styles', () => ({ useSurfaceFill: () => '#ffffff' }));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { textSecondary: '#666', primary: '#000', border: '#eee' } }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user?: { username?: string | null } | null): string | null => {
    const username = (user?.username ?? '').trim().replace(/^@/, '');
    return username.length > 0 ? username : null;
  },
}));
jest.mock('@/components/UserName', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: ({ name }: { name?: string }) => <RNText>{name}</RNText> };
});
jest.mock('@/components/common/LinkifiedText', () => {
  const { Text: RNText } = jest.requireActual<typeof import('react-native')>('react-native');
  return { LinkifiedText: ({ text }: { text?: string }) => <RNText>{text}</RNText> };
});
jest.mock('@/components/AccountBadge', () => ({ AccountBadge: () => null }));
jest.mock('@/components/Compose/CollabAcceptSheet.bloom', () => {
  // `CollabAcceptSheet`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    __esModule: true,
    CollabAcceptSheet: () => null,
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
  return { ...mod, CollabAcceptSheet: asView(mod.CollabAcceptSheet) };
});
jest.mock('../notificationDescriptors', () => ({
  getDescriptor: () => ({
    icon: () => null,
    colorToken: 'primary',
    actionPhrase: () => 'liked your post',
  }),
}));
jest.mock('@/lib/utils', () => ({ cn: (...args: unknown[]) => args.filter(Boolean).join(' ') }));
jest.mock('@/utils/sheet', () => ({ presentSheet: jest.fn(), presentCancelableSheet: jest.fn() }));
jest.mock('@/components/common/ActionMenu.bloom', () => ({
  showActionMenu: jest.fn(),
  showCancelableActionMenu: jest.fn(),
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
// Nobody is in the user cache: the overlay alone has to carry the correction.
// A `jest.fn` rather than a bare arrow so one test can read the id the row asked
// about — the answer stays `undefined`, so every other test is unaffected.
jest.mock('@/hooks/useCachedUser', () => ({ useUserById: jest.fn(() => undefined) }));
jest.mock('@/lib/queryClient', () => ({
  queryClient: { invalidateQueries: jest.fn() },
}));

import { NotificationItem } from '../NotificationItem';
import { useUserById } from '@/hooks/useCachedUser';
import { noteIdentityChanged } from '@/lib/actorCache';
import { resetIdentityUpdates } from '@/stores/identityUpdates';
import { openAccountStore, signOutForTests } from '@/test-support/accountScope';
import { User } from '@oxy.so/services/ui/client';
import { type Store, withStore } from '@oxy.so/bloom-data';

const PRIMARY_ID = 'actor-primary';
const SECONDARY_ID = 'actor-secondary';

notifyManager.setScheduler((callback) => callback());

function groupedLike(): GroupedNotification {
  const lead = {
    _id: 'notif-1',
    recipientId: 'viewer-1',
    actorId: PRIMARY_ID,
    type: 'like',
    entityId: 'post-1',
    entityType: 'post',
    read: false,
    createdAt: '2026-08-03T00:00:00.000Z',
  } as unknown as TRawNotification;

  return {
    key: 'notif-1',
    type: 'like',
    entityId: 'post-1',
    entityType: 'post',
    hasUnread: true,
    createdAt: '2026-08-03T00:00:00.000Z',
    actors: [
      { id: PRIMARY_ID, name: 'Primary', username: 'primary', avatar: 'primary-before' },
      { id: SECONDARY_ID, name: 'Secondary', username: 'secondary', avatar: 'secondary-before' },
    ],
    totalActors: 2,
    notificationIds: ['notif-1'],
    leadNotification: lead,
    isGroup: true,
    expandable: false,
  } as unknown as GroupedNotification;
}

let mounted: TestRenderer.ReactTestRenderer | null = null;
let queryClient: QueryClient | null = null;
let store: Store;

/** Whether the account's `User` holds anybody: these must run with it empty. */
function heldUsers(): string[] {
  return withStore(store, () => User.ids());
}

beforeEach(() => {
  store = openAccountStore();
});

function renderRow(item: GroupedNotification = groupedLike()) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  act(() => {
    mounted = TestRenderer.create(
      <QueryClientProvider client={queryClient as QueryClient}>
        <NotificationItem
          item={item}
          onMarkAsRead={jest.fn()}
          onDelete={jest.fn()}
          captureIntent={() => ({ viewerId: 'viewer-1', epoch: 1 })}
          isCurrentIntent={() => true}
          ownNotificationSurface={async (_intent, present) =>
            present(new AbortController().signal, () => {})
          }
        />
      </QueryClientProvider>,
    );
  });
  if (!mounted) throw new Error('the row did not render');
  return mounted;
}

/** Every avatar in the collapsed strip, in render order. */
function stripAvatars(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAllByProps({ testID: 'strip-avatar' })
    .map((node) => String(node.props.children));
}

afterEach(() => {
  const renderer = mounted;
  if (renderer) act(() => renderer.unmount());
  mounted = null;
  queryClient?.clear();
  queryClient = null;
  resetIdentityUpdates();
  signOutForTests();
  jest.clearAllMocks();
});

describe('a grouped notification follows every actor it names', () => {
  it('starts from the actors the notification arrived with', () => {
    const renderer = renderRow();
    // The positive control for the two assertions below: without it, a strip
    // that rendered nothing would make them pass by finding nothing to disagree.
    expect(stripAvatars(renderer)).toEqual(
      expect.arrayContaining(['primary-before', 'secondary-before']),
    );
  });

  it('repaints a NON-PRIMARY actor when their profile is edited', () => {
    const renderer = renderRow();

    act(() => {
      noteIdentityChanged({ id: SECONDARY_ID, avatar: 'secondary-after' });
    });

    const avatars = stripAvatars(renderer);
    expect(avatars).toEqual(expect.arrayContaining(['secondary-after']));
    expect(avatars).not.toEqual(expect.arrayContaining(['secondary-before']));
    // and the primary is untouched
    expect(avatars).toEqual(expect.arrayContaining(['primary-before']));
    // The overlay carried it: nobody is held in the account's `User`.
    expect(heldUsers()).toEqual([]);
  });

  it('repaints the primary actor too', () => {
    const renderer = renderRow();

    act(() => {
      noteIdentityChanged({ id: PRIMARY_ID, avatar: 'primary-after' });
    });

    const avatars = stripAvatars(renderer);
    expect(avatars).toEqual(expect.arrayContaining(['primary-after']));
    expect(avatars).not.toEqual(expect.arrayContaining(['primary-before']));
    expect(heldUsers()).toEqual([]);
  });

  it('leaves a row alone when somebody else is edited', () => {
    const renderer = renderRow();

    act(() => {
      noteIdentityChanged({ id: 'nobody-here', avatar: 'x' });
    });

    expect(stripAvatars(renderer)).toEqual(
      expect.arrayContaining(['primary-before', 'secondary-before']),
    );
  });
});

/**
 * The row reads the user cache only for an actor whose id an Oxy lookup could
 * resolve, so that a placeholder id never fires a stray per-row request. That
 * gate was a 24-hex ObjectId test, and Oxy has minted uuid v7 since its
 * 2026-07-31 cutover — so for every account created after that date the row
 * asked about NOBODY and kept whatever name and avatar the notification arrived
 * with, permanently. The bug is invisible from the outside (the fallback renders
 * fine), which is why the assertion is on the id the row asks about.
 */
describe('the actor whose profile the row resolves', () => {
  const asked = () => (useUserById as jest.Mock).mock.calls.map((call) => call[0]);

  it('does not look up the synthetic system actor and still resolves a real actor after reuse', () => {
    const system = groupedLike();
    system.actors[0] = { id: 'system', name: 'System', username: 'system' };
    system.isGroup = false;
    system.actors = [system.actors[0]];

    const renderer = renderRow(system);
    expect(asked().at(-1)).toBeUndefined();
    expect(JSON.stringify(renderer.toJSON())).toContain('System');

    const actual = groupedLike();
    act(() => {
      renderer.update(
        <QueryClientProvider client={queryClient as QueryClient}>
          <NotificationItem
            item={actual}
            onMarkAsRead={jest.fn()}
            onDelete={jest.fn()}
            captureIntent={() => ({ viewerId: 'viewer-1', epoch: 1 })}
            isCurrentIntent={() => true}
            ownNotificationSurface={async (_intent, present) =>
              present(new AbortController().signal, () => {})
            }
          />
        </QueryClientProvider>,
      );
    });
    expect(asked().at(-1)).toBe(PRIMARY_ID);

    act(() => {
      renderer.update(
        <QueryClientProvider client={queryClient as QueryClient}>
          <NotificationItem
            item={system}
            onMarkAsRead={jest.fn()}
            onDelete={jest.fn()}
            captureIntent={() => ({ viewerId: 'viewer-1', epoch: 1 })}
            isCurrentIntent={() => true}
            ownNotificationSurface={async (_intent, present) =>
              present(new AbortController().signal, () => {})
            }
          />
        </QueryClientProvider>,
      );
    });
    expect(asked().at(-1)).toBeUndefined();
    expect(JSON.stringify(renderer.toJSON())).toContain('System');
  });

  it('asks about a uuid v7 actor id', () => {
    const uuidActor = '01a0821e-d61a-7a78-b5d1-afb1850bd5a4';
    const item = groupedLike();
    item.actors[0].id = uuidActor;

    renderRow(item);

    expect(asked()).toContain(uuidActor);
  });

  it('asks about a legacy 24-hex actor id', () => {
    const hexActor = '65fdc8c8c8c8c8c8c8c8c8c8';
    const item = groupedLike();
    item.actors[0].id = hexActor;

    renderRow(item);

    expect(asked()).toContain(hexActor);
  });

  it('asks about an id of no particular shape, because shape is not the question', () => {
    renderRow();

    expect(asked()).toContain(PRIMARY_ID);
  });

  it('asks about nobody when the actor carries no id at all', () => {
    const item = groupedLike();
    delete (item.actors[0] as { id?: string }).id;

    renderRow(item);

    expect(asked().every((id) => id === undefined)).toBe(true);
  });
});
