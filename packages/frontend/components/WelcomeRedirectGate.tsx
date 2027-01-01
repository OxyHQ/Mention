import { Redirect, usePathname } from 'expo-router';
import { Platform } from 'react-native';
import { isWelcomePath, welcomeReturnPath } from '@/components/welcome/welcomeRoute';
import { useWelcomeStatus } from '@/hooks/useWelcome';

/**
 * Sends an account that has not been through `/welcome` there, once, and back
 * to where it was going afterwards (`next`). It renders nothing otherwise, and
 * it never touches the home screen itself: the flow is its own route.
 */
export function WelcomeRedirectGate() {
  const { needsWelcome } = useWelcomeStatus();
  const pathname = usePathname();
  if (!needsWelcome || isWelcomePath(pathname)) return null;
  const next = welcomeReturnPath(pathname, Platform.OS === 'web' ? globalThis.location : undefined);
  return <Redirect href={{ pathname: '/welcome', params: next === '/' ? {} : { next } }} />;
}
