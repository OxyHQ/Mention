import { BloomNativeWindTheme } from '@oxy.so/app-preset/nativewind-theme';
import { useNavigationTheme } from '@oxy.so/bloom/theme';
import { ThemeProvider } from 'expo-router';
import type { ReactNode } from 'react';

// The native stack host paints before its first scene can cover it.
// Keep that frame and NativeWind's tokens on the same Bloom palette.
export function NativeThemeBridge({ children }: { children: ReactNode }) {
  const navigationTheme = useNavigationTheme();
  return (
    <ThemeProvider value={navigationTheme}>
      <BloomNativeWindTheme>{children}</BloomNativeWindTheme>
    </ThemeProvider>
  );
}
