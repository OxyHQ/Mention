import { useEffect, useRef, useCallback, useState } from 'react';
import { Platform } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useAuth } from '@oxy.so/services/ui/client';
import { useCanPost } from '@/hooks/useCanPost';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { focusAdjacentPost } from '@/utils/focusAdjacentPost';

const COMBO_TIMEOUT = 1000; // 1 second to press second key after 'g'

interface KeyboardShortcutsState {
  showHelpModal: boolean;
  setShowHelpModal: (show: boolean) => void;
}

export const SHORTCUTS = [
  { keys: ['n'], description: 'New post' },
  { keys: ['Ctrl', 'n'], description: 'New post' },
  { keys: ['/'], description: 'Search' },
  { keys: ['j'], description: 'Next post' },
  { keys: ['k'], description: 'Previous post' },
  { keys: ['g', 'h'], description: 'Go home' },
  { keys: ['g', 'n'], description: 'Go to Activity' },
  { keys: ['g', 'e'], description: 'Go to explore' },
  { keys: ['g', 's'], description: 'Go to saved' },
  { keys: ['g', 'p'], description: 'Go to profile' },
  { keys: ['?'], description: 'Show keyboard shortcuts' },
  { keys: ['Escape'], description: 'Close modal' },
] as const;

export function useKeyboardShortcuts(): KeyboardShortcutsState {
  const [showHelpModal, setShowHelpModal] = useState(false);
  const router = useRouter();
  const { user, canUsePrivateApi, signIn } = useAuth();
  const canPost = useCanPost();
  const profileHandle = getNormalizedUserHandle(user);
  const pendingComboRef = useRef<string | null>(null);
  const comboTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCombo = useCallback(() => {
    pendingComboRef.current = null;
    if (comboTimerRef.current) {
      clearTimeout(comboTimerRef.current);
      comboTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // Don't trigger shortcuts when typing in inputs
      const target = event.target as HTMLElement;
      const tagName = target?.tagName?.toLowerCase();
      if (
        tagName === 'input' ||
        tagName === 'textarea' ||
        tagName === 'select' ||
        target?.isContentEditable
      ) {
        // Still allow Escape in inputs
        if (event.key !== 'Escape') return;
      }

      const key = event.key;

      // Handle Escape
      if (key === 'Escape') {
        clearCombo();
        setShowHelpModal(false);
        return;
      }

      // Handle second key of g-combo
      if (pendingComboRef.current === 'g') {
        clearCombo();
        event.preventDefault();
        switch (key) {
          case 'h':
            router.push('/');
            return;
          case 'n':
            router.push('/activity');
            return;
          case 'e':
            router.push('/explore');
            return;
          case 's':
            router.push('/saved');
            return;
          case 'p':
            {
              if (profileHandle) {
                router.push(`/@${profileHandle}`);
              }
            }
            return;
          default:
            // Invalid combo, fall through
            break;
        }
      }

      // Handle first key presses
      if (key === 'g' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        pendingComboRef.current = 'g';
        comboTimerRef.current = setTimeout(clearCombo, COMBO_TIMEOUT);
        return;
      }

      // Ctrl+n or plain n -> compose. Requires a usable private session; a
      // signed-out (or still-resolving) viewer is offered the SDK sign-in modal
      // instead of being dropped on the composer's auth prompt.
      if (canPost && key === 'n' && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (canUsePrivateApi) {
          router.push('/compose');
        } else {
          signIn().catch(() => {});
        }
        return;
      }

      // j / k -> next / previous post
      if ((key === 'j' || key === 'k') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (focusAdjacentPost(key === 'j' ? 1 : -1)) event.preventDefault();
        return;
      }

      // / -> search
      if (key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        router.push('/search');
        return;
      }

      // ? -> help modal
      if (key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShowHelpModal((prev) => !prev);
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      clearCombo();
    };
  }, [router, profileHandle, clearCombo, canUsePrivateApi, canPost, signIn]);

  return { showHelpModal, setShowHelpModal };
}
