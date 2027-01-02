import { useDialogControl } from '@oxy.so/bloom/dialog';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { usePreventRemove } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import {
  discardDraftDialogActions,
  type ComposeDialogAction,
  type DiscardDraftDialogDeps,
} from './composeDialogActions';
import { useComposeExit, type ComposePresentation } from './useComposeExit';

type Attempt = {
  phase: 'asking' | 'saving' | 'leaving';
  repeat?: () => void;
};

// An expanded reply's teardown reads this synchronously, even if the dialog
// is still animating out. Saving, discarding and publishing all settle it.
function useDraftResolution() {
  const resolved = useRef(false);
  const wasDraftResolved = useCallback(() => resolved.current, []);
  const resolveDraft = useCallback(() => {
    resolved.current = true;
  }, []);
  return { resolveDraft, wasDraftResolved };
}

/** A pushed editor can be removed by the system before its first autosave.
 * Keep the actual screen mounted until the same decision as the header Back.
 * Tab drafts stay mounted. A Deck column must never veto its parent Expo route. */
export function useComposeDraftExit(
  presentation: ComposePresentation,
  hasUnsavedWork: boolean,
  draft: Omit<DiscardDraftDialogDeps, 'dismiss'>,
) {
  const exit = useComposeExit(presentation);
  const control = useDialogControl();
  const panel = useOptionalPanelRouter();
  const shouldAsk = presentation === 'pushed' && hasUnsavedWork;
  const [leaving, setLeaving] = useState(false);
  const [pending, setPending] = useState<ComposeDialogAction['color'] | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const { resolveDraft, wasDraftResolved } = useDraftResolution();
  useLayoutEffect(
    () => () => {
      // A late save from a previous account must not pop the next editor.
      attempt.current = null;
    },
    [],
  );

  const ask = useCallback(
    (repeat?: () => void) => {
      if (attempt.current) return;
      attempt.current = { phase: 'asking', repeat };
      control.open();
    },
    [control],
  );
  const disablePrevention = usePreventRemove(shouldAsk && !leaving && !panel, ({ repeat }) =>
    ask(repeat),
  );

  function leave(navigate: () => void, repeat?: () => void) {
    if (presentation === 'tab') return navigate();
    if (attempt.current?.phase === 'leaving') return;
    attempt.current = { phase: 'leaving' };
    setLeaving(true);
    // Expo's repeat disables this exact guard and replays the blocked action.
    // Header and publication exits have their own Back / cold-link fallback.
    if (repeat) return repeat();
    disablePrevention();
    navigate();
  }

  async function decide(action: ComposeDialogAction) {
    const current = attempt.current;
    if (current?.phase !== 'asking' || !action.onPress) return;
    // Claim the decision synchronously. Keep the dialog over the editor until
    // persistence settles so closing cannot discard a newer keystroke.
    current.phase = 'saving';
    setPending(action.color);
    try {
      await action.onPress();
    } finally {
      if (attempt.current === current) control.close();
    }
  }

  const actions = discardDraftDialogActions({ ...draft, dismiss: resolveDraft }).map((action) => ({
    ...action,
    disabled: pending !== null,
    loading: pending === action.color,
    shouldCloseOnPress: !action.onPress,
    onPress: action.onPress ? () => decide(action) : undefined,
  }));

  return {
    wasDraftResolved,
    dismiss: () => (shouldAsk ? ask() : leave(exit.dismiss)),
    leaveAfterPublish: () => {
      if (presentation === 'pushed') resolveDraft();
      leave(exit.leaveAfterPublish);
    },
    draftPrompt: {
      control,
      actions,
      dismissOnBackdrop: pending === null,
      dismissOnBack: pending === null,
      onClose: () => {
        // Resume navigation only once the dialog is gone. Failed saves,
        // Keep editing and an ordinary dismissal all keep the route protected.
        const current = attempt.current;
        if (!current || current.phase === 'leaving') return;
        setPending(null);
        if (wasDraftResolved()) leave(exit.dismiss, current.repeat);
        else attempt.current = null;
      },
    },
  };
}
