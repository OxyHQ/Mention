import TestRenderer, { act } from 'react-test-renderer';
import ChatInbox from '@/app/(app)/chat/index';
import Conversation from '@/app/(app)/chat/[id]';
import Channel from '@/app/(app)/chat/ch/[handle]';

let mockParams: Record<string, string> = {};
let mockFocused = false;
const mockOpen = jest.fn();
jest.mock('expo-router', () => ({ useRoute: () => ({ params: mockParams, key: 'route' }) }));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpen }));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({}),
  useIsFocused: () => mockFocused,
  useLocalSearchParams: () => mockParams,
  Redirect: 'Redirect',
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/screen', () => ({ Screen: 'Screen' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));

beforeEach(() => {
  mockParams = { id: 'ada-1', handle: 'news', token: 'ignored', returnUrl: 'ignored' };
  mockFocused = false;
  mockOpen.mockClear();
});

it.each([
  [ChatInbox, ''],
  [Conversation, 'c/ada-1'],
  [Channel, 'ch/news'],
] as const)('hands a focused chat route to Allo exactly once (%s)', (Route, path) => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Route />);
  });
  expect(mockOpen).not.toHaveBeenCalled();
  for (const focused of [true, false, true]) {
    mockFocused = focused;
    act(() => renderer.update(<Route />));
  }
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(mockOpen).toHaveBeenCalledWith(
    { app: `allo://${path}`, web: `https://allo.you/${path}` },
    'allo.open',
    'replace',
  );
  act(() => renderer.unmount());
});

it('rejects an invalid path and never opens a default chat for it', () => {
  mockFocused = true;
  mockParams = { id: 'a/b' };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Conversation />);
  });
  expect(mockOpen).not.toHaveBeenCalled();
  expect(renderer.root.findByProps({ href: '/' })).toBeDefined();
  act(() => renderer.unmount());
});

it('passes an already-decoded draft to native Allo without interpreting its URL again', () => {
  mockFocused = true;
  mockParams = {
    compose: '1',
    text: 'https://mention.org/t/one%20two?x=%26+&to=ignored',
    to: 'user',
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ChatInbox />);
  });
  const web = new URL(mockOpen.mock.calls[0][0].web);
  expect(Object.fromEntries(web.searchParams)).toEqual({ text: mockParams.text, to: 'user' });
  act(() => renderer.unmount());
});
