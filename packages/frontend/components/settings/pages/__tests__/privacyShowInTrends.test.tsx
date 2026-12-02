import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';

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
jest.mock('@/components/SupervisedFeatureGate', () => ({
  SupervisedFeatureGate: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));
jest.mock('@/lib/recommendationFilters', () => ({
  DEFAULT_RECOMMENDATION_FILTERS: {},
  getRecommendationFilters: jest.fn(async () => ({})),
  saveRecommendationFilters: jest.fn(async () => undefined),
}));
jest.mock('@/stores/safetyInvalidation', () => ({ invalidateSafetyFilters: jest.fn() }));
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
  });
});
