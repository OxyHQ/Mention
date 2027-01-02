import type { OxyServices } from '@oxy.so/core';
import { focusManager } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { SYRA_API_URL, SYRA_SOCKET_URL } from '@/config';
import { SOCKET_EVENT_ROOMS_LIVE_UPDATED } from '@/constants/realtimeEvents';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { createMentionSocketSession } from '@/lib/mentionSocketSession';

// One read per burst, even if people keep joining and leaving without a lull.
const SETTLE_MS = 5000;

/**
 * Syra broadcasts changes to the listing on its main namespace. Audio and
 * per-room events belong to /rooms and are loaded only when joining a room.
 */
export function watchFollowingRooms(
  viewer: string,
  oxy: OxyServices,
  refresh: () => void,
  renew: () => void,
) {
  if (currentAccountId() !== viewer) return;
  const session = createMentionSocketSession(oxy, SYRA_API_URL, SYRA_SOCKET_URL, renew);
  const socket = io(SYRA_SOCKET_URL, {
    auth: session.auth,
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnectionAttempts: 10,
  });
  let stopped = false;
  let running = false;
  let frozen = false;
  let connected = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function changed() {
    if (!running || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!stopped && currentAccountId() === viewer && focusManager.isFocused()) refresh();
    }, SETTLE_MS);
  }
  function onConnect() {
    // Mount and foreground already trigger queries. A network reconnect can
    // miss a room ending even without the app changing visibility.
    if (connected) changed();
    connected = true;
  }
  function updateFocus(focused: boolean) {
    const next = !stopped && !frozen && focused && currentAccountId() === viewer;
    if (running === next) return;
    running = next;
    if (running) {
      socket.connect();
    } else {
      clearTimeout(timer);
      timer = undefined;
      connected = false;
      socket.disconnect();
    }
  }
  // As for the Mention sockets, release the WebSocket during pagehide,
  // before the browser checks back/forward cache eligibility.
  const page = typeof window === 'undefined' ? undefined : window;
  function onPage(event: PageTransitionEvent) {
    if (!event.persisted) return;
    frozen = event.type === 'pagehide';
    updateFocus(focusManager.isFocused());
  }
  page?.addEventListener?.('pagehide', onPage);
  page?.addEventListener?.('pageshow', onPage);
  const releaseFocus = focusManager.subscribe(updateFocus);
  const releaseAccount = subscribeAccount(() => {
    if (currentAccountId() !== viewer) stop();
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    page?.removeEventListener?.('pagehide', onPage);
    page?.removeEventListener?.('pageshow', onPage);
    releaseAccount();
    releaseFocus();
    socket.off('connect', onConnect);
    socket.off(SOCKET_EVENT_ROOMS_LIVE_UPDATED, changed);
    updateFocus(false);
    session.dispose();
  }
  socket.on('connect', onConnect);
  socket.on(SOCKET_EVENT_ROOMS_LIVE_UPDATED, changed);
  session.bind(stop);
  updateFocus(focusManager.isFocused());
  return stop;
}
