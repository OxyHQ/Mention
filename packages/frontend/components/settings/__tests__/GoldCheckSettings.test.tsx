import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';

import { GoldCheckSettings } from '../GoldCheckSettings.bloom';

/**
 * Settings → Appearance → "Gold reputation check".
 *
 * The switch is offered only to a fully trusted Plus viewer whose reputation check is enabled;
 * turning it saves `goldReputationCheck` on the appearance settings and refreshes the viewer's
 * public reputation check.
 */

const mockUpdate = jest.fn();
const mockInvalidate = jest.fn();
const mockToastError = jest.fn();
const mockState = {
  trust: 100,
  plus: true,
  check: { enabled: true } as { enabled: boolean } | undefined,
  isError: false,
  value: {} as { goldReputationCheck?: boolean },
};

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'viewer-1' } }),
}));
jest.mock('@/utils/trustScore', () => ({ trustScoreOf: () => mockState.trust }));
jest.mock('@/hooks/useMentionPlusAccess', () => ({
  useMentionPlusAccess: () => ({ hasAccess: mockState.plus }),
}));
jest.mock('@/hooks/useReputationCheck', () => ({
  useReputationCheck: (id: string | undefined) => ({
    data: id ? mockState.check : undefined,
    isError: mockState.isError,
  }),
}));
jest.mock('@/hooks/useViewerSettings', () => ({
  useViewerSettingsSection: () => ({
    value: mockState.value,
    update: (...args: unknown[]) => mockUpdate(...args),
    isLoading: false,
  }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: (...args: unknown[]) => mockInvalidate(...args) }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}));
jest.mock('@oxy.so/bloom/settings-modal', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    SettingsGeneralPage: ({
      sections,
    }: {
      sections: { key: string; rows: { key: string; control?: React.ReactNode }[] }[];
    }) => (
      <View testID="gold-check-page">
        {sections.flatMap((s) => s.rows.map((r) => <View key={r.key}>{r.control}</View>))}
      </View>
    ),
  };
});
jest.mock('@oxy.so/bloom/switch', () => {
  const { TouchableOpacity } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Switch: ({
      checked,
      disabled,
      onCheckedChange,
      accessibilityLabel,
    }: {
      checked: boolean;
      disabled?: boolean;
      onCheckedChange: (value: boolean) => void;
      accessibilityLabel?: string;
    }) => (
      <TouchableOpacity
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ checked, disabled }}
        onPress={() => onCheckedChange(!checked)}
      />
    ),
  };
});

const LABEL = 'Gold reputation check';

async function render() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(toElement(GoldCheckSettings()));
  });
  return renderer;
}

/** The drawn Switch (the element with the switch's own props). */
function switchOf(renderer: TestRenderer.ReactTestRenderer) {
  const [node] = renderer.root.findAll(
    (n) => n.props.accessibilityLabel === LABEL && typeof n.props.onCheckedChange === 'function',
  );
  return node;
}

beforeEach(() => {
  mockUpdate.mockReset().mockResolvedValue(undefined);
  mockInvalidate.mockReset().mockResolvedValue(undefined);
  mockToastError.mockReset();
  Object.assign(mockState, {
    trust: 100,
    plus: true,
    check: { enabled: true },
    isError: false,
    value: {},
  });
});

describe('GoldCheckSettings', () => {
  it.each([
    ['trust below 100', { trust: 99 }],
    ['no Plus', { plus: false }],
    ['check disabled', { check: { enabled: false } }],
    ['check failed', { isError: true }],
  ])('draws nothing with %s', async (_name, patch) => {
    Object.assign(mockState, patch);
    const renderer = await render();
    expect(renderer.root.findAllByProps({ testID: 'gold-check-page' })).toHaveLength(0);
  });

  it('starts on and saves goldReputationCheck off, then refreshes the check', async () => {
    const renderer = await render();
    const toggle = () => switchOf(renderer);
    expect(toggle().props.checked).toBe(true);

    await act(async () => {
      toggle().props.onCheckedChange(!toggle().props.checked);
    });

    expect(mockUpdate).toHaveBeenCalledWith({ goldReputationCheck: false });
    expect(mockInvalidate).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['viewer-1']),
    });
    expect(mockToastError).not.toHaveBeenCalled();
    expect(toggle().props.disabled).toBe(false);
  });

  it('shows the saved value and reports a failed save', async () => {
    mockState.value = { goldReputationCheck: false };
    mockUpdate.mockRejectedValue(new Error('offline'));
    const renderer = await render();
    const toggle = () => switchOf(renderer);
    expect(toggle().props.checked).toBe(false);

    await act(async () => {
      toggle().props.onCheckedChange(!toggle().props.checked);
    });

    expect(mockUpdate).toHaveBeenCalledWith({ goldReputationCheck: true });
    expect(mockInvalidate).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith('Could not save settings. Please try again.');
    expect(toggle().props.disabled).toBe(false);
  });
});
