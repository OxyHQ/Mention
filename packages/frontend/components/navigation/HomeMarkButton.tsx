import { type ReactNode, useCallback, useEffect, useId, useRef } from 'react';
import { type GestureResponderEvent, Platform, Pressable, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { useFrontScroller, useScreenViewport, useScreenVisible } from '@oxy.so/bloom/screen';

export interface HomeMarkActions {
  tabsId: string;
  tabsOpen: boolean;
  onToggleTabs: () => void;
  onRefresh: () => void;
}

const DOUBLE_TAP_MS = 300;
// Bloom's Screen treats the first four points as the top on tab reselect.
const AT_TOP = 4;

/** Only the mark has two gestures. Reselecting Home keeps Bloom's normal behaviour. */
export function HomeMarkButton({
  children,
  tabsId,
  tabsOpen,
  onToggleTabs,
  onRefresh,
}: HomeMarkActions & { children: ReactNode }) {
  const { t } = useTranslation();
  const frontScroller = useFrontScroller();
  const viewport = useScreenViewport();
  const visible = useScreenVisible();
  const reduced = usePrefersReducedMotion();
  const hintId = useId();
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTap = useCallback(() => {
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = null;
  }, []);
  // A covered Home must never move the next screen's front scroller.
  useEffect(() => (visible ? cancelTap : undefined), [visible, cancelTap]);

  function goToTop(refresh: boolean) {
    const scroller = frontScroller();
    if (!refresh && (scroller?.offset() ?? 0) <= AT_TOP) {
      onToggleTabs();
      return;
    }
    if (reduced && viewport) viewport.scrollTo({ y: 0, animated: false });
    else scroller?.scrollToOffset(0);
    if (refresh) onRefresh();
  }

  function press(event: GestureResponderEvent) {
    if (!visible) return;
    if (Platform.OS === 'web') {
      // RN Web forwards keyboard activation as a keyup, and assistive technology
      // can send a synthetic click (detail 0). Neither waits for a second tap.
      const input = event.nativeEvent ?? event;
      if ('key' in input || ('detail' in input && input.detail === 0)) {
        cancelTap();
        goToTop('shiftKey' in input && input.shiftKey === true);
        return;
      }
    }
    // Pressable delivers both presses. Defer the first so a double press never
    // toggles the strip, even for a single frame, before refreshing.
    if (pending.current !== null) {
      cancelTap();
      goToTop(true);
    } else {
      pending.current = setTimeout(() => {
        pending.current = null;
        goToTop(false);
      }, DOUBLE_TAP_MS);
    }
  }

  const toggleLabel = tabsOpen ? t('header.hideTabs') : t('header.showTabs');
  const refreshLabel = t('header.refresh');
  const web = Platform.OS === 'web';
  return (
    <Pressable
      testID="mention-home-mark"
      accessibilityRole="button"
      accessibilityLabel="Mention"
      aria-expanded={tabsOpen}
      {...(web
        ? {
            'aria-controls': tabsId,
            'aria-keyshortcuts': 'Shift+Enter',
            'aria-describedby': hintId,
          }
        : {
            accessibilityActions: [
              { name: 'toggleTabs', label: toggleLabel },
              { name: 'refresh', label: refreshLabel },
            ],
            onAccessibilityAction: ({ nativeEvent: { actionName } }) => {
              if (!visible) return;
              cancelTap();
              if (actionName === 'toggleTabs') onToggleTabs();
              if (actionName === 'refresh') goToTop(true);
            },
          })}
      style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}
      onPress={press}
    >
      {children}
      {web && (
        <Text nativeID={hintId} style={{ display: 'none' }}>
          {`${toggleLabel}. ${refreshLabel} (Shift+Enter)`}
        </Text>
      )}
    </Pressable>
  );
}
