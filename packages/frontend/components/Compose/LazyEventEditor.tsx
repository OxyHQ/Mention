import { lazy, Suspense, useState } from 'react';
import type { EventEditor } from './EventEditor.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

type EventEditorProps = Parameters<typeof EventEditor>[0];

// The event editor loads when it is first drawn. Statically imported by both the composer and
// the event screen, it was shared between their chunks and so landed in the web boot chunk, with
// every input control it draws (text fields, the date picker, the dialog). It is the one lazy
// boundary for both.
const EventEditorView = lazy(() =>
  import('./EventEditor.bloom').then((module) => ({
    default: (props: EventEditorProps) => toElement(module.EventEditor(props)),
  })),
);

export function LazyEventEditor(props: EventEditorProps) {
  return (
    <Suspense fallback={null}>
      <EventEditorView {...props} />
    </Suspense>
  );
}

/** True from the first render where `open` is true on: a lazy editor mounts on first open and stays. */
export function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}
