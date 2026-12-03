import { useEffect, useRef } from 'react';
import { useAccountTheme, useAuth } from '@oxy.so/services/ui/client';
import { useBloomTheme, APP_COLOR_PRESETS, type AppColorName } from '@oxy.so/bloom/theme';
import { APP_DEFAULT_COLOR_PRESET, isColorEntitled } from '@/lib/colorEntitlement';

let presetSelectionEpoch = 0;

/** An explicit picker action supersedes a saved handle color held during auth startup. */
export function markPresetSelection(): void {
  presetSelectionEpoch += 1;
}

function isAppColorName(value: string): value is AppColorName {
  return Object.hasOwn(APP_COLOR_PRESETS, value);
}

/**
 * Mention's theme bridge. The Oxy account theme (colour always, mode while this
 * device follows the account) is the SDK's `useAccountTheme`; Mention adds only
 * its preset policy: `canUse` withholds a preset this viewer is not entitled to, and
 * a preset already applied is revoked below.
 *
 * Mount ONCE, near the auth root.
 */
export function useAccountThemeSync(): void {
  const { user, canUsePrivateApi } = useAuth();
  const username = canUsePrivateApi ? user?.username : undefined;
  const { colorPreset, setColorPreset } = useBloomTheme();
  useAccountTheme({ canUse: (name) => isColorEntitled(name, { username }) });

  // REVOKE a preset the viewer is no longer entitled to.
  //
  // The account preference and Bloom's local storage can both contain an old
  // choice, including the retired premium preset. Validate both.
  //
  // Keep a handle-owned color through auth startup for the same account. If the
  // account changes or the viewer chooses a different color, clear the fallback.
  const withheld = useRef<{ userId: string; preset: AppColorName; epoch: number } | null>(null);
  useEffect(() => {
    if (!isColorEntitled(colorPreset, { username })) {
      withheld.current =
        user?.id && isAppColorName(colorPreset)
          ? { userId: user.id, preset: colorPreset, epoch: presetSelectionEpoch }
          : null;
      setColorPreset(APP_DEFAULT_COLOR_PRESET);
      return;
    }
    const held = withheld.current;
    if (!held) return;
    if (
      held.userId !== user?.id ||
      held.epoch !== presetSelectionEpoch ||
      colorPreset !== APP_DEFAULT_COLOR_PRESET
    ) {
      withheld.current = null;
      return;
    }
    if (isColorEntitled(held.preset, { username })) {
      withheld.current = null;
      setColorPreset(held.preset);
    }
  }, [user, colorPreset, setColorPreset, username]);
}
