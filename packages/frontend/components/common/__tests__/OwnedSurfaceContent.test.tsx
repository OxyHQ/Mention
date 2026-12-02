import TestRenderer, { act } from 'react-test-renderer';
import { useOwnedNotificationSurfaces } from '@/hooks/useOwnedNotificationSurfaces';
import type { NotificationIntent } from '@/types/notificationIntent';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { OwnedSurfaceContent } from '../OwnedSurfaceContent.bloom';

type Present = (signal: AbortSignal, onClosed: () => void) => Promise<string>;
type Open = (intent: NotificationIntent, present: Present) => Promise<string | undefined>;

it('removes only the content whose owner aborts', async () => {
  const first = new AbortController();
  const second = new AbortController();
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <>
        {toElement(OwnedSurfaceContent({ signal: first.signal, children: Embed('first') }))}
        {toElement(OwnedSurfaceContent({ signal: second.signal, children: Embed('second') }))}
      </>,
    );
  });
  expect(renderer.toJSON()).toEqual(['first', 'second']);
  await act(async () => first.abort());
  expect(renderer.toJSON()).toBe('second');
  expect(second.signal.aborted).toBe(false);
  await act(async () => renderer.unmount());
});

// With its owner hook. It lives here, not in the hook's suite: that suite's StrictMode case counts
// layout-effect replays, and with the Bloom language runtime loaded in the same Jest registry it
// counts one.
it('keeps ownership through exit and hides content if the session changes', async () => {
  let open!: Open;
  let signal!: AbortSignal;
  let complete!: (value: string) => void;
  let current = true;
  const listeners = new Set<() => void>();
  function Screen() {
    open = useOwnedNotificationSurfaces(
      () => current,
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    );
    return null;
  }
  let screen!: TestRenderer.ReactTestRenderer;
  let visualExit!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    screen = TestRenderer.create(<Screen />);
  });
  const result = open({ viewerId: 'A', epoch: 1 }, (owner) => {
    signal = owner;
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  await act(async () => {
    visualExit = TestRenderer.create(
      toElement(OwnedSurfaceContent({ signal, children: Embed('private content') })),
    );
  });
  expect(visualExit.toJSON()).toBe('private content');
  await act(async () => {
    complete('confirmed');
    await result;
  });
  expect(await result).toBe('confirmed');
  expect(visualExit.toJSON()).toBe('private content');
  await act(async () => {
    current = false;
    for (const listener of listeners) listener();
  });
  expect(visualExit.toJSON()).toBeNull();
  expect(listeners.size).toBe(0);
  await act(async () => {
    screen.unmount();
    visualExit.unmount();
  });
});
