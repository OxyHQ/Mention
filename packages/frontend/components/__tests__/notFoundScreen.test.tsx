/**
 * The app's one 404: Bloom's empty state with the `notFound` illustration, and a
 * single way out that goes home (replacing the broken entry, so Back does not
 * return to it). `+not-found` and `[username]` both render this.
 */
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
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

import { NotFoundScreen } from '../NotFoundScreen.bloom';
import PlusNotFound from '../../app/(app)/+not-found';
import { toElement } from '@oxy.so/bloom-language';

function emptyStateOf(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.findByType('EmptyState' as unknown as React.ElementType);
}

beforeEach(() => mockReplace.mockClear());

it('draws the notFound illustration with the 404 copy, and its one action goes home', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(toElement(NotFoundScreen()));
  });
  const empty = emptyStateOf(renderer);
  expect(empty.props).toMatchObject({
    illustration: 'notFound',
    title: 'This page does not exist',
    subtitle: 'The link may be broken, or the page may have moved.',
  });
  expect(empty.props.action.label).toBe('Go to home');

  act(() => empty.props.action.onPress());
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('is the same screen the +not-found route renders', () => {
  expect(PlusNotFound).toBe(NotFoundScreen);
});
