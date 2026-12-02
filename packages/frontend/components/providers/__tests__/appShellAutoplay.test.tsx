import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { AgeProtections } from '@oxy.so/contracts/client';
import { AppShellProviders } from '../AppShellProviders.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

/**
 * A minor's account never autoplays (oxy ADR 0068): the one playback authority
 * is told so. Nobody else's own autoplay setting is overridden, which is what
 * passing nothing means.
 */

const mockPlaybackProps: Array<{ autoplay?: boolean }> = [];
jest.mock('@oxy.so/bloom/video-playback', () => ({
  VideoPlaybackProvider: (props: { autoplay?: boolean; children: React.ReactNode }) => {
    mockPlaybackProps.push({ autoplay: props.autoplay });
    return props.children;
  },
}));
jest.mock('@/components/navigation/MentionNavigation', () => ({
  MentionNavigation: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('../CommunityNoteProvider.bloom', () => {
  // `CommunityNoteProvider`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    CommunityNoteProvider: ({ children }: { children: React.ReactNode }) => children,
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
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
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
  return { ...mod, CommunityNoteProvider: asView(mod.CommunityNoteProvider) };
});

let mockProtections: AgeProtections;
jest.mock('@/hooks/useAgeProtections', () => ({
  useAgeProtections: () => mockProtections,
}));

function autoplayFor(protections: AgeProtections): boolean | undefined {
  mockProtections = protections;
  mockPlaybackProps.length = 0;
  act(() => {
    TestRenderer.create(
      toElement(
        AppShellProviders({
          children: Embed(
            <>
              <></>
            </>,
          ),
        }),
      ),
    );
  });
  expect(mockPlaybackProps).toHaveLength(1);
  return mockPlaybackProps[0].autoplay;
}

describe('AppShellProviders and autoplay', () => {
  it('turns autoplay off for a protected profile', () => {
    expect(
      autoplayFor({
        feedProfile: 'protected',
        autoplay: 'never',
        quietHours: { start: '22:00', end: '07:00' },
      }),
    ).toBe(false);
  });

  it('leaves autoplay to the person’s own setting otherwise', () => {
    expect(
      autoplayFor({ feedProfile: 'standard', autoplay: 'personal', quietHours: null }),
    ).toBeUndefined();
  });
});
