import TestRenderer, { act } from 'react-test-renderer';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { AppRootErrorBoundary } from '../AppRootErrorBoundary.bloom';

const mockRecover = jest.fn();
jest.mock('@/lib/chunkReload', () => ({
  recoverChunkError: (error: unknown) => mockRecover(error),
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
const mockCopy = jest.fn(async (_text: string) => true);
jest.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => mockCopy(text) }));

function Thrower(): never {
  throw new Error('boom');
}

type Instance = TestRenderer.ReactTestInstance;

function textOf(node: Instance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(textOf).join('');
}

/** The pressable control whose label reads `label`, if one is drawn. */
function control(root: Instance, label: string): Instance | undefined {
  return root
    .findAll(
      (node) =>
        typeof node.type !== 'string' &&
        typeof node.props.onPress === 'function' &&
        node.props.accessibilityRole === 'button',
    )
    .find((node) => textOf(node) === label);
}

/** The recovery's retry: the action Bloom's empty state draws, when it has one. */
function retryAction(root: Instance): { label: string; onPress: () => void } | undefined {
  return root.findByProps({ testID: 'app-error-state' }).props.action;
}

function renderThrowing() {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      toElement(AppRootErrorBoundary({ children: Embed(<Thrower />) })),
    );
  });
  return { renderer, restore: () => consoleError.mockRestore() };
}

beforeEach(() => {
  mockRecover.mockClear();
  mockCopy.mockClear();
});

/**
 * The last-resort boundary draws the illustrated recovery when the app throws: `fallback`
 * must hand ErrorBoundary a React element (a language node there would throw again, past
 * the boundary).
 */
it('reports the error and draws the recovery with a retry and a way to copy the details', async () => {
  const { renderer, restore } = renderThrowing();
  try {
    expect(mockRecover).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
    const state = renderer.root.findByProps({ testID: 'app-error-state' });
    expect(textOf(state)).toContain('Oops! Something went wrong');
    expect(retryAction(renderer.root)?.label).toBe('Retry');

    const copy = control(renderer.root, 'Copy error details');
    expect(copy).toBeDefined();
    await act(async () => copy?.props.onPress());
    expect(mockCopy).toHaveBeenCalledWith(expect.stringContaining('boom'));
    expect(control(renderer.root, 'Copied')).toBeDefined();
  } finally {
    act(() => renderer.unmount());
    restore();
  }
});

it('drops the retry and says to reopen the app once the retries are used', () => {
  const { renderer, restore } = renderThrowing();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const retry = retryAction(renderer.root);
      expect(retry?.label).toBe('Retry');
      act(() => retry?.onPress());
    }
    expect(retryAction(renderer.root)).toBeUndefined();
    expect(textOf(renderer.root.findByProps({ testID: 'app-error-state' }))).toContain(
      'This keeps failing. Close and reopen the app.',
    );
  } finally {
    act(() => renderer.unmount());
    restore();
  }
});
