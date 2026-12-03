import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';

import { AvailablePrivacySettingsScreen as PrivacyScreen } from '../privacy.bloom';
import { toElement } from '@oxy.so/bloom-language';

/**
 * Settings → Privacy → "Appear in trends".
 *
 * An account may show up in the trends when many people mention it, so the
 * switch starts ON for an account that never set it, and turning it off is saved
 * as `privacy.showInTrends` on the same settings document as every other toggle.
 * (A minor or a private account never appears, whatever this says; that is
 * decided server-side and this switch cannot override it.)
 */

const mockApi = { get: jest.fn(), put: jest.fn() };

// The analytics-consent switch on this page reads device storage.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockApi.get(...args),
    put: (...args: unknown[]) => mockApi.put(...args),
  },
  isNotFoundError: () => false,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer-1' },
    isAuthenticated: true,
    isAuthResolved: true,
    canUsePrivateApi: true,
    isPrivateApiPending: false,
  }),
  OxySignInButton: () => null,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@/context/MentionSettingsContext', () => ({
  useSettingsRouter: () => ({ push: jest.fn() }),
}));
jest.mock('@/components/SupervisedFeatureGate.bloom', () => {
  // `SupervisedFeatureGate`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    SupervisedFeatureGate: ({ children }: { children: React.ReactNode }) => children,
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
  return { ...mod, SupervisedFeatureGate: asView(mod.SupervisedFeatureGate) };
});
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `SettingsSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ SettingsSkeleton: () => null }))() as Record<string, unknown>;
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
  return { ...mod, SettingsSkeleton: asView(mod.SettingsSkeleton) };
});
jest.mock('@/lib/recommendationFilters', () => ({
  DEFAULT_RECOMMENDATION_FILTERS: {},
  getRecommendationFilters: jest.fn(async () => ({})),
  saveRecommendationFilters: jest.fn(async () => undefined),
}));
jest.mock('@/stores/safetyInvalidation', () => ({ invalidateSafetyFilters: jest.fn() }));
jest.mock('@/stores/feedRankingInvalidation', () => ({ notifyFeedRankingChanged: jest.fn() }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/icons/RiEarthLine', () => ({ RiEarthLine: () => null }));
jest.mock('@oxy.so/bloom/icons/RiRefreshLine', () => ({ RiRefreshLine: () => null }));
jest.mock('@oxy.so/bloom/icons/RiSparklingLine', () => ({ RiSparklingLine: () => null }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: require('react-native').View,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/switch', () => {
  const { TouchableOpacity } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Switch: ({
      checked,
      onCheckedChange,
      accessibilityLabel,
    }: {
      checked: boolean;
      onCheckedChange: (value: boolean) => void;
      accessibilityLabel?: string;
    }) => (
      <TouchableOpacity
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ checked }}
        onPress={() => onCheckedChange(!checked)}
      />
    ),
  };
});

/** React Query notifies subscribers on a macrotask; let the read and the save land. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('Settings → Privacy → appear in trends', () => {
  it('starts on and saves showInTrends when turned off', async () => {
    mockApi.get.mockResolvedValue({ data: { privacy: { profileVisibility: 'public' } } });
    mockApi.put.mockResolvedValue({
      data: { privacy: { profileVisibility: 'public', showInTrends: false } },
    });

    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={queryClient}>
          {toElement(PrivacyScreen())}
        </QueryClientProvider>,
      );
    });
    await settle();

    const toggle = () =>
      renderer.root.findByProps({ accessibilityLabel: 'settings.privacy.showInTrends' });
    expect(toggle().props.checked).toBe(true);

    await act(async () => {
      toggle().props.onCheckedChange(false);
    });
    await settle();

    expect(mockApi.put).toHaveBeenCalledWith('/profile/settings', {
      privacy: { showInTrends: false },
    });
    expect(toggle().props.checked).toBe(false);
    await act(async () => renderer.unmount());
  });
});

it('defaults to showing boosted posts and reloads feeds for the account after saving', async () => {
  queryClient.clear();
  mockApi.get.mockResolvedValue({ data: { privacy: { profileVisibility: 'public' } } });
  mockApi.put.mockResolvedValue({
    data: { privacy: { profileVisibility: 'public', hideBoostedPosts: true } },
  });

  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={queryClient}>{toElement(PrivacyScreen())}</QueryClientProvider>,
    );
  });
  await settle();

  const toggle = () =>
    renderer.root.findByProps({ accessibilityLabel: 'settings.privacy.hideBoostedPosts' });
  expect(toggle().props.checked).toBe(false);
  await act(async () => toggle().props.onCheckedChange(true));
  await settle();

  expect(mockApi.put).toHaveBeenLastCalledWith('/profile/settings', {
    privacy: { hideBoostedPosts: true },
  });
  expect(toggle().props.checked).toBe(true);
  expect(notifyFeedRankingChanged).toHaveBeenCalledWith('viewer-1');
  const allowsOthers = () =>
    renderer.root.findByProps({ accessibilityLabel: 'settings.privacy.allowBoostsFromOthers' });
  expect(allowsOthers().props.checked).toBe(true);
  mockApi.put.mockResolvedValue({
    data: { privacy: { hideBoostedPosts: true, allowBoostsFromOthers: false } },
  });
  await act(async () => allowsOthers().props.onCheckedChange(false));
  await settle();
  expect(mockApi.put).toHaveBeenLastCalledWith('/profile/settings', {
    privacy: { allowBoostsFromOthers: false },
  });
  expect(allowsOthers().props.checked).toBe(false);
  await act(async () => renderer.unmount());
});
