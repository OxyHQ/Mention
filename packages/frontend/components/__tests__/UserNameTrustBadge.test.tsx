import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import UserName from '../UserName';

/**
 * The trust badge beside a name: nothing at level 0, Bloom's mark at 1..4, and
 * INERT unless the caller opted in with a handler (only the profile page does),
 * so a feed row's tap is never swallowed. The mark is a host element here so each
 * assertion reads what the component handed Bloom, not Bloom's own drawing.
 */

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'), useTheme: () => ({ colors: { text: '#000' } }) }));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'), toast: jest.fn() }));
jest.mock('expo-clipboard', () => ({}));
jest.mock('@/components/AccountBadge', () => ({ AccountBadge: () => null }));
jest.mock('@oxy.so/bloom/trust-badge', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  return {
    ...jest.requireActual('@oxy.so/bloom/trust-badge'),
    TrustBadge: (props: Record<string, unknown>) =>
      ReactActual.createElement('TrustBadgeMark', props),
  };
});

function badges(element: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  return renderer.root.findAll((node) => String(node.type) === 'TrustBadgeMark');
}

describe('UserName trust badge', () => {
  it('draws nothing at level 0 or without a level', () => {
    expect(badges(<UserName name="Nate" trustScore={0} />)).toHaveLength(0);
    expect(badges(<UserName name="Nate" />)).toHaveLength(0);
  });

  it('draws the badge at the account level, inert without a handler', () => {
    const [mark, ...rest] = badges(<UserName name="Nate" trustScore={30} />);

    expect(rest).toHaveLength(0);
    expect(mark.props.score).toBe(30);
    expect(mark.props.onPress).toBeUndefined();
  });

  it('becomes pressable only when the caller passes the explainer handler', () => {
    const onExplainTrust = jest.fn();
    const [mark] = badges(<UserName name="Nate" trustScore={2} onExplainTrust={onExplainTrust} />);

    expect(mark.props.onPress).toBe(onExplainTrust);
  });
});
