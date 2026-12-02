/**
 * Reports anonymous traffic events — a profile visit, a click on a link in a
 * post — to `POST /statistics/events` (OxyHQ/Mention#2371), ONLY from a device
 * whose owner turned on "Share anonymous usage statistics"
 * (`lib/analyticsConsent.ts`). With consent off nothing leaves the device.
 *
 * Fire and forget: each report returns at once and never delays the navigation
 * or the link it describes. Events are queued and sent together a moment later,
 * and a failed send is dropped (these are best-effort counters, not a log).
 */

import {
  TRAFFIC_EVENT_BATCH_MAX,
  type TrafficEvent,
  type TrafficEventBatch,
} from '@mention/shared-types/trafficInsights';
import { hasAnalyticsConsent } from '@/lib/analyticsConsentState';

/**
 * How a batch reaches the API. Installed once at boot (`lib/trafficTransport.ts`)
 * rather than imported here, so the post rows that import this module do not
 * also import the API client and the SDK behind it. Until it is installed,
 * nothing is sent.
 */
export type TrafficTransport = (batch: TrafficEventBatch) => Promise<void>;
let transport: TrafficTransport | null = null;

export function setTrafficTransport(next: TrafficTransport | null): void {
  transport = next;
}

const FLUSH_DELAY_MS = 2_000;
/** The same profile visit (same origin) is not re-sent within this window. */
const REPEAT_WINDOW_MS = 30 * 60 * 1000;

let queue: TrafficEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const lastSent = new Map<string, number>();

async function flush(): Promise<void> {
  flushTimer = null;
  const events = queue;
  queue = [];
  // Consent is checked again at send time: turning it off drops what is queued.
  const send = transport;
  if (events.length === 0 || !send || !hasAnalyticsConsent()) return;
  for (let i = 0; i < events.length; i += TRAFFIC_EVENT_BATCH_MAX) {
    const batch: TrafficEventBatch = { events: events.slice(i, i + TRAFFIC_EVENT_BATCH_MAX) };
    // Best effort: a report that cannot be sent is dropped.
    await send(batch).catch(() => undefined);
  }
}

function enqueue(event: TrafficEvent, repeatKey?: string): void {
  if (!hasAnalyticsConsent()) return;
  if (repeatKey) {
    const now = Date.now();
    const previous = lastSent.get(repeatKey);
    if (previous !== undefined && now - previous < REPEAT_WINDOW_MS) return;
    lastSent.set(repeatKey, now);
  }
  queue.push(event);
  flushTimer ??= setTimeout(() => void flush(), FLUSH_DELAY_MS);
}

/**
 * Where a profile visit came from: the post whose author header or avatar was
 * pressed. Noted just before navigating and read once by the profile screen, so
 * the URL carries nothing.
 */
const ORIGIN_TTL_MS = 15_000;
let pendingOrigin: { profileId: string; postId: string; at: number } | null = null;

export function noteProfileVisitOrigin(profileId: string | undefined, postId: string | undefined) {
  if (profileId && postId) pendingOrigin = { profileId, postId, at: Date.now() };
}

function takeProfileVisitOrigin(profileId: string): string | undefined {
  const origin = pendingOrigin;
  pendingOrigin = null;
  if (!origin || origin.profileId !== profileId || Date.now() - origin.at > ORIGIN_TTL_MS) {
    return undefined;
  }
  return origin.postId;
}

/** A local profile was opened. The caller skips the viewer's own profile and remote ones. */
export function reportProfileVisit(profileId: string): void {
  const fromPostId = takeProfileVisitOrigin(profileId);
  enqueue(
    fromPostId
      ? { type: 'profile_visit', profileId, fromPostId }
      : { type: 'profile_visit', profileId },
    `visit:${profileId}:${fromPostId ?? ''}`,
  );
}

/** A link in a post's text or its link card was opened. */
export function reportLinkClick(postId: string | undefined): void {
  if (postId) enqueue({ type: 'link_click', postId });
}

/** Test seam: send what is queued now. */
export function flushTrafficReportsForTests(): Promise<void> {
  if (flushTimer) clearTimeout(flushTimer);
  return flush();
}

/** Test seam: forget queued events and the repeat window. */
export function resetTrafficReporterForTests(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  queue = [];
  lastSent.clear();
  pendingOrigin = null;
}
