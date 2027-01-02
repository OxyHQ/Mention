import TestRenderer, { act } from 'react-test-renderer';
import {
  AlloChatProvider,
  AlloComposeScreen,
  AlloConversationScreen,
  AlloChannelScreen,
  AlloInboxScreen,
  type AlloChatProviderProps,
} from '@oxy.so/allo-sdk/react';
import type { ChatTarget } from '@/lib/alloLinks';
import AlloWorkspace from '../AlloWorkspace.web';
import { ChatDestination } from '../ChatDestination.web';

const mockRouter = { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() };
const mockOpen = jest.fn();
let mockFocused = true;
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => mockRouter,
  useIsFocused: () => mockFocused,
  Redirect: 'Redirect',
}));
jest.mock('expo-router', () => ({
  get router() {
    return mockRouter;
  },
}));
jest.mock('@/utils/openExternalLink', () => ({
  openExternalLink: (href: string) => mockOpen(href),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }),
}));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@oxy.so/allo-sdk/react', () => ({
  AlloChatProvider: 'AlloChatProvider',
  AlloInboxScreen: 'AlloInboxScreen',
  AlloComposeScreen: 'AlloComposeScreen',
  AlloConversationScreen: 'AlloConversationScreen',
  AlloChannelScreen: 'AlloChannelScreen',
}));

let tree: TestRenderer.ReactTestRenderer;
function workspace(target: ChatTarget) {
  return (
    <AlloWorkspace>
      <ChatDestination {...target} />
    </AlloWorkspace>
  );
}
function show(target: ChatTarget) {
  act(() => tree.update(workspace(target)));
}
beforeEach(() => {
  jest.clearAllMocks();
  mockFocused = true;
  act(() => {
    tree = TestRenderer.create(workspace({ screen: 'inbox' }));
  });
});
afterEach(() => act(() => tree.unmount()));

it('retains the provider and clears only a focused draft accepted by Allo', () => {
  const provider = tree.root.findByType(AlloChatProvider);
  expect(provider.props).toMatchObject({ deviceName: 'Mention Web', language: 'es' });
  expect(tree.root.findAllByType(AlloInboxScreen)).toHaveLength(1);
  const text = 'A&B + %26 🌿';
  const conversation = { screen: 'conversation', id: 'ada', messageId: 'm_2', text } as const;
  mockFocused = false;
  show(conversation);
  const chat = tree.root.findByType(AlloConversationScreen);
  expect(chat.props).toMatchObject({ id: 'ada', messageId: 'm_2', text });
  expect(chat.props.onDraftAccepted).toBeUndefined();
  expect(mockRouter.setParams).not.toHaveBeenCalled();
  mockFocused = true;
  show(conversation);
  expect(tree.root.findByType(AlloConversationScreen)).toBe(chat);
  chat.props.onDraftAccepted();
  expect(mockRouter.setParams).toHaveBeenCalledWith({ text: undefined, to: undefined });
  show({ screen: 'compose', text, to: 'ada,leo' });
  expect(tree.root.findByType(AlloComposeScreen).props).toMatchObject({
    text,
    to: 'ada,leo',
    share: true,
  });
  show({ screen: 'compose' });
  expect(tree.root.findByType(AlloComposeScreen).props.share).toBe(false);
  expect(tree.root.findByType(AlloChatProvider)).toBe(provider);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('keeps SDK navigation in Mention and hands only Allo actions to its origin', () => {
  const { navigate, onCall, onClose } = tree.root.findByType(AlloChatProvider)
    .props as AlloChatProviderProps;
  navigate({ screen: 'conversation', id: 'ada', messageId: 'post_43' });
  expect(mockRouter.push).toHaveBeenCalledWith('/chat/ada?messageId=post_43');
  navigate({ screen: 'inbox' }, 'replace');
  expect(mockRouter.replace).toHaveBeenCalledWith('/chat');
  navigate({ screen: 'conversation', id: 'bad/id' });
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  onCall?.('bad/id', 'voice');
  expect(mockOpen).not.toHaveBeenCalled();
  navigate({ screen: 'settings' });
  navigate({ screen: 'calls' });
  navigate({ screen: 'channels' });
  onCall?.('ada', 'voice');
  onCall?.('ada', 'video');
  expect(mockOpen.mock.calls.flat()).toEqual([
    'https://allo.you/settings',
    'https://allo.you/calls',
    'https://allo.you/channels',
    'https://allo.you/c/ada?call=voice',
    'https://allo.you/c/ada?call=video',
  ]);
  onClose?.();
  expect(mockRouter.replace).toHaveBeenLastCalledWith('/');
});

it('normalizes channel handles and ignores invalid message targets', () => {
  show({ screen: 'channel', handle: '@News', postId: 'story_43' });
  expect(tree.root.findByType(AlloChannelScreen).props).toMatchObject({
    handle: 'news',
    postId: 'story_43',
    focused: true,
  });
  mockFocused = false;
  show({ screen: 'channel', handle: 'news', postId: 'bad/path' });
  expect(tree.root.findByType(AlloChannelScreen).props).toMatchObject({
    postId: undefined,
    focused: false,
  });
  show({ screen: 'channel', handle: 'bad/path' });
  expect(tree.root.findByProps({ href: '/chat' })).toBeDefined();
  show({ screen: 'conversation', id: 'bad/path' });
  expect(tree.root.findByProps({ href: '/chat' })).toBeDefined();
  expect(mockOpen).not.toHaveBeenCalled();
});
