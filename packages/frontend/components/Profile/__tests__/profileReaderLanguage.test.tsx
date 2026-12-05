import 'react-native-gesture-handler/jestSetup';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { LocaleProvider } from '@oxy.so/bloom/locale';
import { toElement } from '@oxy.so/bloom-language';
import {
  mentionPublicClient,
  oxyPublicClient,
  withReaderLanguage,
} from '@/Sources/MentionCore/MentionAPI.bloom';
import { ConnectionsScreen } from '@/Sources/MentionProfile/ConnectionsScreen.bloom';
import { ProfileScreen } from '@/Sources/MentionProfile/ProfileScreen.bloom';

// The profile's .bloom screens (the profile on Android) send the reader's language as
// `Accept-Language` on every read, as React Native's clients do (`utils/api.ts`), so the server
// picks the same language for a post on both.

const user = {
  id: 'u1',
  username: 'nate',
  name: { displayName: 'Nate' },
  createdAt: '2020-03-01T00:00:00.000Z',
  _count: { followers: 1, following: 1 },
};

const requests: Array<{ path: string; language: string | null }> = [];
function answer(path: string): unknown {
  if (path === '/profile/by-handle') return { profile: user };
  if (path.startsWith('/profile/design/')) return { data: { postsCount: 0 } };
  if (path === '/feed/mtn') return { data: { items: [], nextCursor: null } };
  return { users: [], hasMore: false, nextCursor: null };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  requests.length = 0;
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    requests.push({ path, language: new Headers(init?.headers).get('Accept-Language') });
    return new Response(JSON.stringify(answer(path)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
});

// Each drawn screen is unmounted after its test: a mounted one keeps its loading spinner (and with it
// Jest's event loop) running, and Jest never exits.
let drawn: TestRenderer.ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => {
    drawn?.unmount();
  });
  drawn = undefined;
});

async function draw(screen: unknown, locale?: string) {
  await act(async () => {
    drawn = TestRenderer.create(
      <GestureHandlerRootView>
        <LocaleProvider locale={locale}>{toElement(screen as never)}</LocaleProvider>
      </GestureHandlerRootView>,
    );
  });
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
}

const profile = () =>
  ProfileScreen({
    username: '@nate',
    row: (p: { id: string }) => <Text>{p.id}</Text>,
  } as Parameters<typeof ProfileScreen>[0]);

describe("the profile's reads carry the reader's language", () => {
  it('sends it on the account, its design, its pinned post, its posts and its lanes', async () => {
    await draw(profile(), 'en-GB');
    expect(requests.map((r) => r.path).sort()).toEqual(
      [
        '/profile/by-handle',
        '/profile/design/u1',
        '/feed/user/u1/pinned',
        '/feed/mtn',
        '/lanes',
      ].sort(),
    );
    expect(requests.every((r) => r.language === 'en-GB')).toBe(true);
  });

  it('follows the locale the screen is drawn in', async () => {
    await draw(profile(), 'en-AU');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.language === 'en-AU')).toBe(true);
  });

  it("sends it on an account's connections", async () => {
    await draw(
      ConnectionsScreen({ username: 'nate', list: 'followers' } as Parameters<
        typeof ConnectionsScreen
      >[0]),
      'en-GB',
    );
    expect(requests.map((r) => r.path)).toContain('/profile/by-handle');
    expect(requests.every((r) => r.language === 'en-GB')).toBe(true);
  });
});

describe('withReaderLanguage, the one helper every .bloom client shares', () => {
  const language = (client: { headers: unknown }) => {
    const headers = client.headers as Map<string, string> | Record<string, string>;
    return (
      (headers instanceof Map ? headers.get('Accept-Language') : headers['Accept-Language']) ?? null
    );
  };

  it('adds the language to a client without one', () => {
    expect(language(withReaderLanguage(mentionPublicClient(''), 'es'))).toBe('es');
    expect(language(mentionPublicClient('es'))).toBe('es');
    expect(language(oxyPublicClient('es'))).toBe('es');
  });

  it('leaves a client alone for an empty language', () => {
    expect(language(withReaderLanguage(mentionPublicClient(''), ''))).toBeNull();
  });

  it("keeps the language a caller already set (a deliberate override, as the TS clients' do)", () => {
    expect(language(withReaderLanguage(mentionPublicClient('fr'), 'es'))).toBe('fr');
  });
});
