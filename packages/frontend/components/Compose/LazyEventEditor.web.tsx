import { withCalendar } from '@/components/forms/formChunks';
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@oxy.so/bloom/dialog';
import { FormSkeleton } from '@/components/loading/ContentSkeleton';
import type { EventEditorProps } from './EventEditor';

const Event = lazy(() =>
  withCalendar(import('./EventEditor')).then(({ EventEditor }) => ({ default: EventEditor })),
);

function LoadingEvent({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onClose={onClose}
      placement={{ base: 'bottom', md: 'center' }}
      maxWidth={640}
      header={{ title: t('compose.event.editorTitle'), largeTitle: false }}
    >
      <FormSkeleton />
    </Dialog>
  );
}

export function EventEditor(props: EventEditorProps) {
  // The composer mounts two closed editors. Wait for the first open, then keep
  // the real dialog mounted through close so it can finish its animation.
  const [opened, setOpened] = useState(props.visible);
  if (!opened) {
    if (!props.visible) return null;
    setOpened(true);
  }
  return (
    <Suspense fallback={props.visible && <LoadingEvent onClose={props.onClose} />}>
      <Event {...props} />
    </Suspense>
  );
}
