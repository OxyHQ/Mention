import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { articleService } from '@/services/articleService';
import PostArticleModal from '../PostArticleModal';

const mockClose = jest.fn();
let mockBreakpoint: string;
jest.mock('@oxy.so/bloom/dialog', () => ({
  Dialog: 'ArticleDialog',
  useDialogContext: () => ({ close: mockClose }),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'CloseArticle' }));
jest.mock('@oxy.so/bloom/icons/OxyClose', () => ({ OxyClose: 'CloseIcon' }));
jest.mock('@oxy.so/bloom/layout', () => ({ ScrollArea: 'ReaderScroll' }));
jest.mock('@oxy.so/bloom/hooks', () => ({
  useWindowBreakpoint: () => mockBreakpoint,
  useCssSafeAreaInsets: (insets: unknown) => insets,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 12, bottom: 16, left: 10 }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_: string, options?: { defaultValue?: string }) => options?.defaultValue ?? '',
  }),
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ DetailSkeleton: 'ReaderSkeleton' }));
jest.mock('@/components/common/LinkifiedText', () => ({ LinkifiedText: 'ArticleText' }));
jest.mock('@/services/articleService', () => ({ articleService: { getArticle: jest.fn() } }));
jest.mock('@oxy.so/core/logger', () => ({ logger: { error: jest.fn() } }));

const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const getArticle = jest.mocked(articleService.getArticle);
const onClose = jest.fn();
let renderer: TestRenderer.ReactTestRenderer | undefined;

function show(props: Partial<React.ComponentProps<typeof PostArticleModal>>) {
  const element = <PostArticleModal visible onClose={onClose} {...props} />;
  act(() => {
    if (renderer) renderer.update(element);
    else renderer = TestRenderer.create(element);
  });
  if (!renderer) throw Error('Reader was not mounted');
  return renderer.root;
}

function articleText() {
  return renderer?.root.findAllByType('ArticleText' as never).map((node) => node.props.text);
}

beforeEach(() => {
  mockBreakpoint = 'md';
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
  jest.clearAllMocks();
  getArticle.mockReset();
});

it.each([
  ['web', 'base', true],
  ['web', 'sm', true],
  ['web', 'md', false],
  ['web', 'xl', false],
  ['android', 'lg', true],
  ['ios', 'base', true],
] as const)('uses one Bloom dismissal owner on %s %s', (os, tier, fullscreen) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
  mockBreakpoint = tier;
  const root = show({ title: ' Title ', body: ' Copy ', articleId: 'one' });
  const dialog = root.findByType('ArticleDialog' as never);
  expect(dialog.props).toMatchObject({
    startOpen: true,
    label: 'Article',
    placement: 'center',
    presentation: fullscreen ? 'fullscreen' : 'default',
    scrollable: false,
  });
  expect(dialog.props.open).toBeUndefined();
  expect(dialog.props.dismissOnBack).toBeUndefined();
  expect(root.findAllByType('ReaderScroll' as never)).toHaveLength(1);
  const header = root.findByProps({ title: 'Article', onBack: null });
  expect(header.props.safeArea).toBe(fullscreen);
  const viewport = StyleSheet.flatten(root.findByType(View).props.style);
  expect(viewport.paddingBottom).toBe(fullscreen ? 16 : undefined);
  expect(viewport.paddingRight).toBe(fullscreen ? 12 : undefined);
  expect(viewport.paddingLeft).toBe(fullscreen ? 10 : undefined);
  expect(articleText()).toEqual(['Title', 'Copy']);
  expect(getArticle).not.toHaveBeenCalled();
  const close = root.findByType('CloseArticle' as never);
  expect(close.props.accessibilityLabel).toBe('Close');
  act(() => close.props.onPress());
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  act(() => dialog.props.onClose());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('does not open or fetch before the post asks to read', () => {
  act(() => {
    renderer = TestRenderer.create(
      <PostArticleModal visible={false} articleId="one" onClose={onClose} />,
    );
  });
  expect(renderer?.toJSON()).toBeNull();
  expect(getArticle).not.toHaveBeenCalled();
});

it('preserves one fetch, the scroll owner and the dialog through a width change', async () => {
  getArticle.mockResolvedValueOnce({ id: 'one', body: 'Reply' });
  const root = show({ articleId: 'one', title: 'First title' });
  const dialog = root.findByType('ArticleDialog' as never);
  const scroll = root.findByType('ReaderScroll' as never);
  expect(root.findByType('ReaderSkeleton' as never)).toBeDefined();
  mockBreakpoint = 'base';
  show({ articleId: 'one', title: 'New title' });
  await act(async () => {});
  expect(root.findByType('ArticleDialog' as never)).toBe(dialog);
  expect(root.findByType('ReaderScroll' as never)).toBe(scroll);
  expect(dialog.props.presentation).toBe('fullscreen');
  expect(getArticle).toHaveBeenCalledTimes(1);
  expect(articleText()).toEqual(['New title', 'Reply']);
});

it('clears the previous article before loading another and on failure', async () => {
  getArticle.mockResolvedValueOnce({ id: 'one', title: 'First', body: 'Previous copy' });
  show({ articleId: 'one' });
  await act(async () => {});
  expect(articleText()).toEqual(['First', 'Previous copy']);
  getArticle.mockRejectedValueOnce(new Error('Unavailable'));
  const root = show({ articleId: 'two', title: 'Second' });
  expect(articleText()).toEqual([]);
  expect(root.findByType('ReaderSkeleton' as never)).toBeDefined();
  await act(async () => {});
  expect(articleText()).toEqual(['Second']);
  expect(root.findByProps({ accessibilityRole: 'alert' }).props.children).toBe(
    'Failed to load article.',
  );
});

it('ignores a late response after the post has supplied inline copy', async () => {
  let finish!: (value: Awaited<ReturnType<typeof getArticle>>) => void;
  getArticle.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  show({ articleId: 'one' });
  show({ articleId: 'one', title: 'Inline', body: 'Copy' });
  await act(async () => {
    finish({ id: 'one', title: 'Stale', body: 'Older copy' });
  });
  expect(articleText()).toEqual(['Inline', 'Copy']);
  expect(getArticle).toHaveBeenCalledTimes(1);
});

it('retains translated fallbacks for an empty article', () => {
  const root = show({ title: '  ', body: ' ' });
  expect(articleText()).toEqual(['Untitled article']);
  expect(root.findByType(Text).props.children).toBe('No content provided.');
});
