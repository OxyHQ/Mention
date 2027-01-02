import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Dialog, useDialogHeader } from '@oxy.so/bloom/dialog';
import { Loading } from '@oxy.so/bloom/loading';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { confirmDialog } from '@/utils/alerts';
import { DraftConflictError } from '@/utils/draftSession';
import {
  deleteStoryDraft,
  openStoryDraft,
  saveStoryDraft,
  storyDraftRevision,
  type LocalStory,
  type SavedStory,
} from './storyDraftShelf';

interface Session {
  viewer: string;
  signal: AbortSignal;
  onClose: () => void;
}

/** Wait before mounting any inputs. A slow device read must never replace
 * words or media selected while it was in progress. */
export function StoryDraftShelf({
  children,
  ...session
}: Session & {
  children: (draft?: SavedStory) => ReactNode;
}) {
  const [saved, setSaved] = useState<SavedStory | null>();
  useEffect(() => () => saved?.release(), [saved]);
  return saved === undefined ? (
    <DraftChoice {...session} choose={setSaved} />
  ) : (
    children(saved ?? undefined)
  );
}

function DraftChoice({
  viewer,
  signal,
  onClose,
  choose,
}: Session & {
  choose: (saved: SavedStory | null) => void;
}) {
  const { t } = useTranslation();
  const { capture } = usePublicationContinuation();
  const [revision, setRevision] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'checking' | 'resume' | 'delete' | undefined>('checking');
  const working = useRef(false);
  const enter = useEffectEvent(capture);
  useEffect(() => {
    if (busy !== 'checking') return;
    const active = enter();
    let disposed = false;
    const current = () => !disposed && !signal.aborted && !!active?.();
    void storyDraftRevision({ viewer, current })
      .then((id) => {
        if (!current()) return;
        if (id === null) return choose(null);
        setRevision(id);
        setBusy(undefined);
      })
      .catch(() => {
        if (!current()) return;
        setFailed(true);
        setBusy(undefined);
      });
    return () => {
      disposed = true;
    };
  }, [busy, viewer, signal, choose]);

  useDialogHeader({
    title: t('stories.create.title'),
    showClose: false,
    onBack: busy === 'delete' ? undefined : onClose,
  });

  async function select(action: 'resume' | 'delete') {
    const active = capture();
    const current = () => !signal.aborted && !!active?.();
    if (!current() || busy || working.current || !revision) return;
    working.current = true;
    setBusy(action);
    try {
      if (action === 'resume') {
        const draft = await openStoryDraft({ viewer, current }, revision);
        if (current()) choose(draft);
        else draft.release();
      } else if (
        (await confirmDialog({
          title: t('compose.deleteDraft'),
          message: t('compose.deleteDraftConfirm'),
          okText: t('common.delete'),
          destructive: true,
          signal,
        })) &&
        current()
      ) {
        await deleteStoryDraft({ viewer, current }, revision);
        if (current()) choose(null);
      }
    } catch {
      if (!current()) return;
      if (action === 'delete') toast(t('compose.deleteDraftError'), { type: 'error' });
      else setFailed(true);
    } finally {
      working.current = false;
      if (current()) setBusy(undefined);
    }
  }

  if (busy === 'checking') return <Loading accessibilityLabel={t('common.loading')} />;
  return (
    <View className="p-4 gap-3">
      <Text variant="body-semibold" accessibilityLiveRegion="polite">
        {t(failed ? 'stories.create.draftUnavailable' : 'stories.create.draftHere')}
      </Text>
      <Button
        testID="story-draft-resume"
        disabled={!!busy}
        loading={busy === 'resume'}
        onPress={() => {
          if (!failed) return select('resume');
          setFailed(false);
          setBusy('checking');
          setRevision(undefined);
        }}
      >
        {t(failed ? 'common.retry' : 'stories.create.draftResume')}
      </Button>
      <Button
        testID="story-draft-new"
        appearance="subtle"
        disabled={!!busy}
        onPress={() => choose(null)}
      >
        {t('stories.create.draftNew')}
      </Button>
      {revision && (
        <Button
          testID="story-draft-delete"
          appearance="plain"
          tone="danger"
          disabled={!!busy}
          loading={busy === 'delete'}
          onPress={() => select('delete')}
        >
          {t('compose.deleteDraft')}
        </Button>
      )}
    </View>
  );
}

export function StoryDraftExit({
  viewer,
  signal,
  onClose,
  onStay,
  revision,
  value,
}: Session & {
  onStay: () => void;
  revision?: string;
  value: LocalStory;
}) {
  const { t } = useTranslation();
  const { capture } = usePublicationContinuation();
  const [replace, setReplace] = useState<string>();
  const [saving, setSaving] = useState(false);
  const working = useRef(false);

  async function save() {
    const active = capture();
    const current = () => !signal.aborted && !!active?.();
    if (!current() || working.current) return;
    working.current = true;
    setSaving(true);
    let saved = false;
    try {
      const actual = await storyDraftRevision({ viewer, current });
      if (!current()) return;
      if (actual && actual !== revision && actual !== replace) {
        if (replace) toast(t('compose.draftChangedRetry'), { type: 'error' });
        setReplace(actual);
        return;
      }
      await saveStoryDraft({ viewer, current }, actual, value);
      if (!current()) return;
      saved = true;
      toast(t('stories.create.draftSaved'), { type: 'success' });
      onClose();
    } catch (error) {
      if (current())
        toast(
          t(
            error instanceof DraftConflictError
              ? 'compose.draftChangedRetry'
              : 'compose.saveDraftFailed',
          ),
          { type: 'error' },
        );
    } finally {
      if (!saved) {
        working.current = false;
        if (current()) setSaving(false);
      }
    }
  }

  return (
    <Dialog
      testID="story-draft-exit"
      open
      title={t(replace ? 'stories.create.draftReplaceTitle' : 'compose.saveDraftTitle')}
      description={t(replace ? 'stories.create.draftReplaceDetail' : 'stories.create.draftDetail')}
      onClose={() => {
        if (!working.current) onStay();
      }}
      dismissOnBack={!saving}
      dismissOnBackdrop={!saving}
      actions={[
        {
          label: t(
            saving
              ? 'common.saving'
              : replace
                ? 'stories.create.draftReplace'
                : 'compose.saveDraft',
          ),
          color: replace ? 'destructive' : 'default',
          shouldCloseOnPress: false,
          disabled: saving,
          loading: saving,
          onPress: save,
        },
        ...(replace
          ? []
          : [
              {
                label: t(revision ? 'stories.create.draftDiscard' : 'stories.create.discard'),
                color: 'destructive' as const,
                shouldCloseOnPress: false,
                disabled: saving,
                onPress: () => {
                  if (!working.current && !signal.aborted && capture()) onClose();
                },
              },
            ]),
        { label: t('stories.create.keepEditing'), color: 'cancel', disabled: saving },
      ]}
    />
  );
}
