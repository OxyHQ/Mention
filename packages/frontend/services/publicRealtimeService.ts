import { API_URL_SOCKET } from '@/config';
import { PUBLIC_REALTIME_EVENTS, PUBLIC_REALTIME_NAMESPACE } from '@mention/shared-types/realtime';
import { io, type Socket } from 'socket.io-client';
import { socketReconnectOptions } from '@/lib/socketReconnect';
import { useTrendsStore } from '@/stores/trendsStore';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('PublicRealtime');
/** Hold the public namespace across quick route changes and account switches. */
export const PUBLIC_REALTIME_IDLE_MS = 10_000;

/**
 * Credential-free Socket.IO subscription for readers with a trends surface open.
 * A public namespace socket can share the transport with an authenticated
 * namespace; its inactivity timer only closes the public subscription.
 */
export class PublicRealtimeService {
  private socket: Socket | null = null;
  private hasDemand = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private frozenForPageCache = false;
  private disabledManagerReconnect = false;

  watchTrendsDemand(): () => void {
    const unsubscribe = useTrendsStore.subscribe((state, previous) => {
      if (state.hasPollingDemand !== previous.hasPollingDemand) {
        this.setDemand(state.hasPollingDemand);
      }
    });
    this.setDemand(useTrendsStore.getState().hasPollingDemand);
    return () => {
      unsubscribe();
      this.hasDemand = false;
      this.clearIdleTimer();
      this.pauseSocket();
    };
  }

  private setDemand(hasDemand: boolean): void {
    this.hasDemand = hasDemand;
    if (hasDemand) {
      this.clearIdleTimer();
      this.connect();
    } else if (this.socket?.active && this.idleTimer === null) {
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        this.pauseSocket();
      }, PUBLIC_REALTIME_IDLE_MS);
      this.idleTimer.unref?.();
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === null) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private readonly handleConnected = () => {
    useTrendsStore.getState().setRealtimeConnected(true);
  };

  private readonly handleDisconnected = () => {
    useTrendsStore.getState().setRealtimeConnected(false);
  };

  private readonly handleTrendsUpdated = () => {
    // The payload is a notice; the data arrives through the one cached, filtered
    // `GET /trending`. Silent so a push never flashes the list back to a spinner.
    useTrendsStore.getState().refreshAfterUpdate();
  };

  /**
   * Resync after a dropped transport. The Manager can also reconnect while
   * only an authenticated namespace is active.
   */
  private readonly handleReconnect = () => {
    if (this.socket?.active && !this.frozenForPageCache) {
      useTrendsStore.getState().resyncAfterReconnect();
    }
  };

  private connect(): void {
    if (this.frozenForPageCache || this.socket?.active) return;
    if (this.socket) {
      // Socket.IO's io() lookup creates a new Manager for a previously seen
      // namespace. Reuse this Socket to keep the shared transport.
      this.socket.connect();
      return;
    }

    this.socket = io(`${API_URL_SOCKET}${PUBLIC_REALTIME_NAMESPACE}`, {
      transports: ['websocket', 'polling'],
      autoConnect: false,
      ...socketReconnectOptions(),
    });

    this.socket.on('connect_error', (error) => {
      logger.warn('Public socket connection failed', { error });
    });
    this.socket.on('connect', this.handleConnected);
    this.socket.on('disconnect', this.handleDisconnected);
    this.socket.on(PUBLIC_REALTIME_EVENTS.TRENDS_UPDATED, this.handleTrendsUpdated);
    // Reconnection has exactly one owner: Socket.IO's Manager.
    this.socket.io.on('reconnect', this.handleReconnect);
    // A cached Manager may already have started the namespace using its own
    // autoConnect setting. A second connect before its ack would join twice.
    if (!this.socket.active) this.socket.connect();
  }

  private pauseSocket(): void {
    this.handleDisconnected();
    if (this.socket?.active) this.socket.disconnect();
  }

  /**
   * Release the transport because the browser is about to freeze the document
   * into its back/forward cache.
   *
   * When the Manager is shared, both namespaces must release their sockets.
   * Disable reconnection during that window so a retry cannot reopen it.
   */
  suspendForPageFreeze(): void {
    if (this.frozenForPageCache) return;
    this.frozenForPageCache = true;
    this.clearIdleTimer();
    if (!this.socket?.active) return;
    this.socket.io.reconnection(false);
    this.disabledManagerReconnect = true;
    this.pauseSocket();
  }

  /** Restore live updates and refresh the list if a trends surface is open. */
  resumeAfterPageRestore(): void {
    if (!this.frozenForPageCache) return;
    this.frozenForPageCache = false;
    if (this.disabledManagerReconnect) {
      this.socket?.io.reconnection(true);
      this.disabledManagerReconnect = false;
    }
    if (!this.hasDemand) return;
    this.connect();
    useTrendsStore.getState().resyncAfterReconnect();
  }

  /** Whether the transport is currently up. Used by tests and diagnostics. */
  get isConnected(): boolean {
    return this.socket?.connected ?? false;
  }
}

export const publicRealtimeService = new PublicRealtimeService();
