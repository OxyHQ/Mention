import { useAskGemie, useAskGemieLauncher } from '@gemies/sdk/ask/lean';
import { captureSheetOrigin } from '@oxy.so/bloom/bottom-sheet';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import { RiPhoneFill } from '@oxy.so/bloom/icons/RiPhoneFill';
import {
  AssistantButton,
  HeaderActions,
  type HeaderAction,
  type AssistantButtonProps,
} from '@oxy.so/bloom/page-header';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@oxy.so/bloom/theme';
import { memo, useRef, type ComponentRef } from 'react';
import type { View } from 'react-native';
import { OxyMicFill } from '@oxy.so/bloom/icons/OxyMicFill';
import { RiMicOffFill } from '@oxy.so/bloom/icons/RiMicOffFill';

interface MentionAssistantProps {
  activityAction?: HeaderAction;
  profileHandle?: string;
}

// Keep streamed caption updates inside the action slot. The lean bridge owns
// the session, sign-in and draft, and loads the conversation only on demand.
export function MentionAssistant({ activityAction, profileHandle }: MentionAssistantProps) {
  const { t } = useTranslation();
  const visible = useScreenVisible();
  const launcher = useAskGemieLauncher({ visible });
  const { openLauncher, canSuggestDraft, toggleMute, endVoice } = useAskGemie();
  const origin = useRef<ComponentRef<typeof View>>(null);
  const voice = launcher?.mode === 'voice';
  const profile = profileHandle !== undefined;
  const id = profile ? 'profile' : 'mention-home';
  const title = profile
    ? t('profile.actions.askAlia', { handle: profileHandle })
    : t('header.askAlia');
  const answering = t('header.alia.answering');
  const restore = t('header.alia.restore');
  const muteLabel =
    launcher?.isMuted === undefined
      ? ''
      : launcher.isMuted
        ? t('header.alia.muted')
        : t('header.alia.live');
  const activity: AssistantButtonProps['activity'] = launcher
    ? {
        phraseId: launcher.phraseId,
        label: voice ? [restore, muteLabel].filter(Boolean).join(' · ') : answering,
        speaker: launcher.speaker === 'user' ? 'user' : 'assistant',
        microphone: voice
          ? launcher.isMuted === undefined
            ? 'pending'
            : launcher.isMuted
              ? 'muted'
              : 'live'
          : undefined,
        text: launcher.text
          ? launcher.role === 'user'
            ? `${t('header.alia.you')} · ${launcher.text}`
            : launcher.text
          : voice
            ? title
            : answering,
      }
    : undefined;
  return (
    <AssistantButton
      ref={origin}
      testID={`${id}-ask`}
      compact={profile}
      label={title}
      shortLabel="Alia"
      suggestions={
        profile
          ? undefined
          : [t('header.alia.suggestions.idea.text'), t('header.alia.suggestions.start.text')]
      }
      paused={!canSuggestDraft}
      activity={activity}
      onPress={(index) => {
        if (!visible) return;
        const from = captureSheetOrigin(origin);
        if (!launcher && canSuggestDraft) {
          // A profile is context for a draft, never consent to send a turn.
          if (profileHandle)
            return openLauncher(from, t('profile.askAlia.prompt', { handle: profileHandle }));
          if (index === 0) return openLauncher(from, t('header.alia.suggestions.idea.draft'));
          if (index === 1) return openLauncher(from, t('header.alia.suggestions.start.draft'));
        }
        openLauncher(from);
      }}
      trailing={
        activityAction || voice
          ? (room, diameter) => (
              <AssistantActions
                id={id}
                room={room}
                activity={activityAction}
                voice={voice}
                endVoice={endVoice}
                muted={voice && !profile && room >= diameter * 2 + 8 ? launcher.isMuted : undefined}
                toggleMute={toggleMute}
              />
            )
          : undefined
      }
    />
  );
}

// Transcript deltas update the caption. The adjacent menu need not remeasure.
const AssistantActions = memo(function AssistantActions({
  id,
  room,
  activity,
  voice,
  endVoice,
  muted,
  toggleMute,
}: {
  id: string;
  room: number;
  activity?: HeaderAction;
  voice: boolean;
  endVoice: () => void;
  muted?: boolean;
  toggleMute: () => void;
}) {
  const { t } = useTranslation();
  return (
    <HeaderActions
      testID={id}
      availableWidth={room}
      accessibilityLabel={t('common.actions', { defaultValue: 'Page actions' })}
      actions={[
        {
          id: 'end-voice',
          icon: EndCallIcon,
          label: t('header.alia.end'),
          visible: voice,
          labelVisibility: 'hidden',
          priority: 1,
          onPress: endVoice,
        },
        ...(muted !== undefined
          ? [
              {
                id: 'toggle-mic',
                icon: muted ? OxyMicFill : RiMicOffFill,
                label: muted ? t('header.alia.unmute') : t('header.alia.mute'),
                onPress: toggleMute,
                labelVisibility: 'hidden' as const,
              },
            ]
          : []),
        ...(activity ? [activity] : []),
      ]}
    />
  );
});

function EndCallIcon({ width, height }: { width?: number; height?: number }) {
  const { colors } = useTheme();
  return (
    <RiPhoneFill
      width={width}
      height={height}
      fill={colors.destructive}
      style={{ transform: [{ rotate: '135deg' }] }}
    />
  );
}
