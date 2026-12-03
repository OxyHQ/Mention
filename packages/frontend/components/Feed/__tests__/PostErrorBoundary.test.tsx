import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { logger } from '@oxy.so/core/logger';
import { recoverChunkError } from '@/lib/chunkReload';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { PostErrorBoundary } from '../PostErrorBoundary.bloom';

/**
 * The boundary around every feed row: one post that throws shows a fallback
 * instead of taking the feed down, retry renders it again, and a recycled row
 * that now shows another post starts clean.
 */

jest.mock('@oxy.so/core/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/lib/chunkReload', () => ({ recoverChunkError: jest.fn() }));

let shouldThrow = false;
function Row({ label }: { label: string }) {
  if (shouldThrow) throw new Error('bad post');
  return <Text>{label}</Text>;
}

function row(postId: string | undefined, label = 'post body'): React.ReactElement {
  return (
    <BloomThemeProvider fonts={false}>
      {toElement(PostErrorBoundary({ postId, children: Embed(<Row label={label} />) }))}
    </BloomThemeProvider>
  );
}

const texts = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((node) => [node.props.children].flat().join(''));

function pressRetry(tree: TestRenderer.ReactTestRenderer) {
  const label = tree.root.findAll((node) => node.props.children === 'Tap to retry')[0];
  let node: TestRenderer.ReactTestInstance | null = label;
  while (node && typeof node.props.onPress !== 'function') node = node.parent;
  if (!node) throw new Error('no pressable around "Tap to retry"');
  act(() => node.props.onPress());
}

describe('PostErrorBoundary', () => {
  let consoleError: jest.SpyInstance;
  beforeEach(() => {
    shouldThrow = false;
    jest.clearAllMocks();
    // React logs every caught render error; the boundary's own report is what this pins.
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it('renders the row while it is healthy', () => {
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(row('p1'));
    });
    expect(texts(tree)).toEqual(['post body']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('shows the fallback for a row that throws, reports it, and retries', () => {
    shouldThrow = true;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(row('p1'));
    });
    expect(texts(tree)).toContain('This post could not be displayed.');
    expect(recoverChunkError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'bad post' }),
    );
    expect(logger.warn).toHaveBeenCalledWith('[PostErrorBoundary] Post p1 crashed: bad post');

    shouldThrow = false;
    pressRetry(tree);
    expect(texts(tree)).toEqual(['post body']);
  });

  it('starts clean when the recycled row takes another post', () => {
    shouldThrow = true;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(row('p1'));
    });
    expect(texts(tree)).toContain('This post could not be displayed.');

    shouldThrow = false;
    act(() => tree.update(row('p2', 'next post')));
    expect(texts(tree)).toEqual(['next post']);
  });

  it('names an unknown post when the row has no id', () => {
    shouldThrow = true;
    act(() => {
      TestRenderer.create(row(undefined));
    });
    expect(logger.warn).toHaveBeenCalledWith('[PostErrorBoundary] Post unknown crashed: bad post');
  });
});
