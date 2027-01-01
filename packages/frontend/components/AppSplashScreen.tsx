import React, { useEffect, useMemo, useState } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { APP_COLOR_NAMES, type AppColorName, type PersistedThemeState } from '@oxy.so/bloom/theme';
import { getPresetBackground } from '@oxy.so/bloom/preset-vars';
import { MentionLoadingMark } from './navigation/MentionLoadingMark';
import { BLOOM_THEME_PERSIST_KEY, BLOOM_THEME_STORAGE } from '@/lib/themePersistence';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('AppSplashScreen');

const LOGO_SIZE = 100;

// The splash renders during font loading via BloomThemeProvider's `onFontsLoading`,
// i.e. BEFORE the theme context is available — so it must NOT depend on `useTheme()`
// (which throws outside the provider). Instead it reads the SAME persisted theme key
// that the provider writes (`BLOOM_THEME_PERSIST_KEY`) and derives a DARK gradient
// from the active preset's DARK-mode `--background` (a very dark, preset-tinted
// surface from the colour engine). The logo are white, so we use the
// dark-mode background — never the preset's near-white light `--background`.

// Safe literal fallback when no preset can be resolved at all (missing key,
// unparseable JSON, unknown preset, storage unavailable). Both stops are dark.
const FALLBACK_GRADIENT: readonly [string, string] = ['#1A1A1A', '#005c67'];

// `defaultColorPreset` passed to BloomThemeProvider in app/_layout.tsx. Used when
// nothing is persisted yet so the splash matches the provider's eventual default.
const DEFAULT_PRESET: AppColorName = 'blue';

// Near-black second stop, shared across presets so the gradient always bottoms out dark.
const DARK_STOP = '#1A1A1A';

/**
 * Build a DARK two-stop gradient from a preset. Stop 1 is the engine's dark-mode
 * `--background` for the preset (a very dark, preset-tinted surface), stop 2 is
 * near-black, so the white logo always stay clearly visible regardless of
 * preset. Falls back to the safe literal when the preset can't be resolved.
 *
 * `getPresetBackground` resolves that one token, not the whole dark set: on a
 * light-mode device nothing else ever reads the dark set, and solving it cost
 * ~50 ms (4x-throttled mobile profile) before the first paint.
 */
function buildDarkGradient(presetName: AppColorName): readonly [string, string] {
  const darkBackground = getPresetBackground(presetName, 'dark');
  if (!darkBackground) return FALLBACK_GRADIENT;
  return [darkBackground, DARK_STOP];
}

/** Validate an unknown value as a known preset name. */
function isAppColorName(value: unknown): value is AppColorName {
  return typeof value === 'string' && APP_COLOR_NAMES.some((name) => name === value);
}

/**
 * Parse a persisted theme JSON string and return its preset name, or `null` if
 * absent/unparseable/unknown. Best-effort: a malformed stored value must never
 * crash the splash.
 */
function readPresetFromRaw(raw: string | null): AppColorName | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PersistedThemeState;
    return isAppColorName(parsed.colorPreset) ? parsed.colorPreset : null;
  } catch {
    // best-effort: a corrupt persisted value falls through to the default preset.
    return null;
  }
}

/**
 * Synchronous web read of the persisted preset. Avoids a flash by resolving the
 * gradient before the first paint. Returns `null` on native or when nothing usable
 * is stored (callers fall back to the default preset).
 */
function readWebPresetSync(): AppColorName | null {
  if (Platform.OS !== 'web') return null;
  const getItem = BLOOM_THEME_STORAGE?.getItem(BLOOM_THEME_PERSIST_KEY);
  // On web the adapter (`webLocalStorage`) is synchronous, so `getItem` is a string.
  return typeof getItem === 'string' || getItem === null ? readPresetFromRaw(getItem) : null;
}

/**
 * On web, the mode the document was painted in before any JavaScript ran: the
 * theme prepaint (`scripts/web-theme-prepaint.mjs`) sets `data-bloom-theme-mode`
 * from the saved theme and the OS preference. Null on native, or on a document
 * without the prepaint.
 */
function webPrepaintMode(): 'light' | 'dark' | null {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
  const mode = document.documentElement.getAttribute('data-bloom-theme-mode');
  return mode === 'light' || mode === 'dark' ? mode : null;
}

/** A painted CSS color token of the document, or `fallback`. */
function documentColor(token: string, fallback: string): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

/** The light-mode logo colour when the document gives none: the blue preset's primary. */
const LIGHT_LOGO_FALLBACK = '#006eaf';

/**
 * The web boot visual, shown while fonts load, while the viewer's cache owner and
 * session resolve, and until startup initialization completes. It is static and
 * unmounts the moment its gate opens: nothing waits for it, so it cannot delay
 * the route or its first requests.
 */
const AppSplashScreen: React.FC = () => {
  // Web resolves synchronously (no flash); native starts at the default preset and
  // updates after a single mount-time async read below.
  const [preset, setPreset] = useState<AppColorName>(() => readWebPresetSync() ?? DEFAULT_PRESET);

  // Native-only: one mount-time async read of the persisted preset. Web already
  // resolved synchronously in the initial state, so this is gated to native.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;
    Promise.resolve(BLOOM_THEME_STORAGE?.getItem(BLOOM_THEME_PERSIST_KEY))
      .then((raw) => {
        if (cancelled) return;
        const stored = readPresetFromRaw(raw ?? null);
        if (stored) setPreset(stored);
      })
      .catch((error: unknown) => {
        // best-effort: keep the default preset if persisted state can't be read.
        logger.warn('Failed to read persisted theme', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const gradient = useMemo(() => buildDarkGradient(preset), [preset]);
  // A document painted light stays light: the dark gradient here turned every
  // light-mode boot into light (prepaint) → dark (splash) → light (app).
  const [lightLogo] = useState(() =>
    webPrepaintMode() === 'light' ? documentColor('--primary', LIGHT_LOGO_FALLBACK) : null,
  );

  if (lightLogo) {
    return (
      <View style={[styles.container, styles.gradient, styles.prepaintBackground]}>
        <View style={styles.logoContainer}>
          <MentionLoadingMark
            size={LOGO_SIZE}
            color={lightLogo}
            accentColor={lightLogo}
            refreshing
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <LinearGradient colors={gradient} style={styles.gradient}>
        <View style={styles.logoContainer}>
          <MentionLoadingMark size={LOGO_SIZE} color="white" accentColor="white" refreshing />
        </View>
      </LinearGradient>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  gradient: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The document's own painted background (react-native-web passes `var()` through).
  prepaintBackground: {
    backgroundColor: 'var(--background)',
  },
  logoContainer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default React.memo(AppSplashScreen);
