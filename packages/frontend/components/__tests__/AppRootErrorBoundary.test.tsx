import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AppRootErrorBoundary } from '../AppRootErrorBoundary';

const mockRetry = jest.fn();
const mockCopy = jest.fn(async (_text: string) => true);
let mockRetryCount = 0;

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('expo-clipboard', () => ({
  setStringAsync: (text: string) => mockCopy(text),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/layout', () => ({ ScrollArea: 'ScrollArea' }));
jest.mock('@oxy.so/bloom-language/core', () => ({ toElement: (child: ReactNode) => child }));
jest.mock('@/components/common/EmptyState.bloom', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    EmptyState: ({ footer, ...props }: { footer: ReactNode }) =>
      React.createElement('RecoveryEmptyState', props, footer),
  };
});
jest.mock('@oxy.so/bloom/error-boundary', () => ({
  AppErrorFallback: () => null,
  buildErrorReport: (error: Error) => error.message,
  ErrorBoundary: ({
    children,
    fallback,
  }: {
    children: ReactNode;
    fallback: ReactNode | ((ctx: object) => ReactNode);
  }) =>
    typeof fallback === 'function'
      ? fallback({
          error: new Error('test failure'),
          errorInfo: null,
          retry: mockRetry,
          retryCount: mockRetryCount,
        })
      : children,
}));

function renderRecovery() {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<AppRootErrorBoundary>{null}</AppRootErrorBoundary>);
  });
  return { tree, state: tree.root.findByType('RecoveryEmptyState' as never) };
}

beforeEach(() => {
  mockRetryCount = 0;
  mockRetry.mockClear();
  mockCopy.mockClear();
});

it('shows an illustrated recovery with retry and a way to copy diagnostics', async () => {
  const { tree, state } = renderRecovery();
  expect(state.props.illustration).toBe('unavailable');
  expect(state.props.title).toBe('error.boundary.title');
  expect(state.props.subtitle).toBe('error.boundary.message');
  act(() => state.props.action.onPress());
  expect(mockRetry).toHaveBeenCalledTimes(1);

  const copy = tree.root.findByType('Button' as never);
  await act(async () => copy.props.onPress());
  expect(mockCopy).toHaveBeenCalledWith('test failure');
  expect(copy.props.children).toBe('common.copied');
  act(() => tree.unmount());
});

it('shows the recovery guidance after all retry attempts are used', () => {
  mockRetryCount = 3;
  const { tree, state } = renderRecovery();
  expect(state.props.subtitle).toBe('error.boundary.exhausted');
  expect(state.props.action).toBeUndefined();
  act(() => tree.unmount());
});
