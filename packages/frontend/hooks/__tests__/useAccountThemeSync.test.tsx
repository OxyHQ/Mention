import TestRenderer, { act } from 'react-test-renderer';
import { markPresetSelection, useAccountThemeSync } from '../useAccountTheme';

/**
 * Mention's preset rules on top of the SDK's account theme: the account colour is
 * handed to `useAccountTheme` gated by entitlement, and a preset already
 * applied is revoked when the viewer is not entitled to it.
 */

const mockSetColorPreset = jest.fn();
let mockAuth: { canUsePrivateApi: boolean; user: unknown };
let mockColorPreset = 'teal';

const mockUseAccountTheme = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  useAccountTheme: (options: unknown) => mockUseAccountTheme(options),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  APP_COLOR_PRESETS: { teal: {}, oxy: {} },
  useBloomTheme: () => ({ colorPreset: mockColorPreset, setColorPreset: mockSetColorPreset }),
}));

jest.mock('@/lib/colorEntitlement', () => ({
  APP_DEFAULT_COLOR_PRESET: 'teal',
  // The free default is always entitled; anything else follows the viewer.
  isColorEntitled: (preset: string, viewer: { username?: string }) =>
    preset === 'teal' || preset === 'blue' || (preset === 'oxy' && viewer.username === 'oxy'),
}));

function SyncProbe() {
  useAccountThemeSync();
  return null;
}

let renderer: TestRenderer.ReactTestRenderer;
function render() {
  act(() => {
    renderer = TestRenderer.create(<SyncProbe />);
  });
}
function rerender() {
  act(() => {
    renderer.update(<SyncProbe />);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockColorPreset = 'teal';
  mockAuth = { canUsePrivateApi: true, user: { username: 'ada' } };
});

it('hands the account colour to the shared hook gated by entitlement', () => {
  render();
  const { canUse } = mockUseAccountTheme.mock.calls[0][0];
  expect(canUse('oxy')).toBe(false);
  expect(canUse('teal')).toBe(true);
});

it('revokes a colour the viewer is no longer entitled to', () => {
  mockColorPreset = 'oxy';
  render();
  expect(mockSetColorPreset).toHaveBeenCalledWith('teal');
});

describe('while the permission read is pending', () => {
  beforeEach(() => {
    mockColorPreset = 'oxy';
    mockAuth = { canUsePrivateApi: false, user: { id: 'ada-id', username: 'oxy' } };
  });

  it('withholds the saved preset, then restores it once the permission arrives', () => {
    render();
    expect(mockSetColorPreset).toHaveBeenLastCalledWith('teal');
    mockColorPreset = 'teal';
    rerender();
    mockAuth = { ...mockAuth, canUsePrivateApi: true };
    rerender();
    expect(mockSetColorPreset).toHaveBeenLastCalledWith('oxy');
  });

  it('keeps the free preset when the permission is denied', () => {
    render();
    mockColorPreset = 'teal';
    rerender();
    rerender();
    expect(mockSetColorPreset.mock.calls).toEqual([['teal']]);
  });

  it('never restores over a newer selection', () => {
    render();
    mockColorPreset = 'teal';
    rerender();
    markPresetSelection();
    mockAuth = { ...mockAuth, canUsePrivateApi: true };
    rerender();
    expect(mockSetColorPreset).not.toHaveBeenCalledWith('oxy');
  });

  it("never restores one account's preset for another account", () => {
    render();
    mockColorPreset = 'teal';
    mockAuth = { canUsePrivateApi: true, user: { id: 'bob-id', username: 'oxy' } };
    rerender();
    expect(mockSetColorPreset).not.toHaveBeenCalledWith('oxy');
  });
});
