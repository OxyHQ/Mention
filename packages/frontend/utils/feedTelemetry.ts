import { useEffect, useRef } from 'react';
import type {
  VideoPlaybackInteractionInput,
  FeedType,
  FeedInteractionEventName,
  FeedInteractionInput,
  FeedInterstitialEventInput,
  TrendEventInput,
} from '@mention/shared-types';
import { buildFeedDescriptor, isAuthorFeedFilter } from '@mention/shared-types/mtn/feedDescriptor';
import { FEED_INTERACTION_BATCH_LIMIT } from '@mention/shared-types/feed';
import { feedService } from '@/services/feedService';
import { trendingService } from '@/services/trendingService';
import { applyServerViewCounts } from '@/stores/postsStore';
import { createLogger } from '@oxy.so/core/logger';
import type { FeedFilters } from './feedUtils';

/**
 * Feed interaction telemetry.
 *
 * The ranking algorithm is fed by per-post impression/dwell/click signals.
 * This module owns BOTH halves of the contract so the web (window virtualizer)
 * and native (FlashList) feeds report identically:
 *
 *  - `resolveFeedDescriptor` turns the Feed component's `type`/`userId`/`filters`
 *    into the same descriptor string the feed was actually fetched with, so an
 *    interaction is attributed to the correct feed source.
 *  - `FeedImpressionTracker` dedupes impressions (once per post per feed
 *    session) and accumulates visible dwell time.
 *  - The module-level queue below coalesces every emitted interaction into
 *    periodic batched writes, so a fast scroll cannot spam
 *    `POST /feed/mtn/interactions`.
 *
 * All writes are best-effort: `feedService.sendFeedInteractions` swallows and
 * debug-logs its own failures, so telemetry can never block or break the feed.
 *
 * The impression batch is the one write here that is not purely outbound — its
 * response carries the view totals the server just moved, which the queue hands
 * to the shared post cache. See `sendPendingBatch`.
 */

const logger = createLogger('FeedTelemetry');

// How long emitted interactions accumulate before a batch is sent. The backend
// admits 10 feed requests per second per IP; a screenful of rows crossing the
// dwell gate together used to emit one request EACH, which blew straight past
// that and lost the overflow to 429s. One flush per window bounds the client to
// a single telemetry request per second no matter how fast the user scrolls.
const FLUSH_INTERVAL_MS = 1000;

/**
 * Pending interactions, shared by every tracker and by `reportFeedInteraction`.
 *
 * Module-level ON PURPOSE: several feeds can be mounted at once (a profile's
 * tabs, the right rail), and the rate limit is per CLIENT, not per feed. Each
 * entry carries its own `feedDescriptor`, so coalescing across trackers is safe
 * and strictly reduces request count. Only ever touched from event handlers and
 * timers — never read during render — so it is not external state a memoized
 * position could freeze.
 */
const pendingInteractions: Array<{ interaction: FeedInteractionInput; viewerId?: string }> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function sendPendingBatch(): void {
  if (pendingInteractions.length === 0) return;
  // Drain at most one batch per request; anything beyond the cap stays queued
  // and goes out on the next flush rather than as one unbounded body.
  const batch = pendingInteractions
    .splice(0, FEED_INTERACTION_BATCH_LIMIT)
    .filter(
      ({ viewerId }) => viewerId === undefined || feedService.isViewerSessionCurrent(viewerId),
    )
    .map(({ interaction }) => interaction);
  if (batch.length === 0) return;
  feedService
    .sendFeedInteractions(batch)
    // The response is not an acknowledgement to discard: it carries the view
    // totals this batch actually moved. Only the server knows whether an
    // impression counted (dedupe window, self-view guard, eligibility), so
    // this is the one moment the viewer's own screens can learn about the
    // view they just caused — otherwise the number stays stale until the
    // next feed fetch, which is what made a watched video look uncounted.
    .then(applyServerViewCounts)
    .catch((error) => {
      // `sendFeedInteractions` already swallows + debug-logs network
      // failures; this guards against any synchronous throw — including one
      // from applying the counts — so telemetry can't bubble into a render.
      logger.debug('Interaction batch failed', { error });
    });
}

function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    sendPendingBatch();
    // A drain that hit the cap leaves a remainder; keep flushing until empty.
    if (pendingInteractions.length > 0) scheduleFlush();
  }, FLUSH_INTERVAL_MS);
}

/** Queue one interaction for the next batched write. */
function enqueueInteraction(interaction: FeedInteractionInput, viewerId?: string): void {
  pendingInteractions.push({ interaction, viewerId });
  scheduleFlush();
}

/**
 * Send everything queued right now, without waiting for the window.
 *
 * Called on feed teardown so navigating away never strands a batch. Sends the
 * WHOLE queue (not just one batch) because there is no later flush to rely on.
 */
export function flushFeedInteractions(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  while (pendingInteractions.length > 0) {
    sendPendingBatch();
  }
}

/**
 * Derive the feed descriptor a Feed instance reports against. Mirrors how
 * `feedService` routes the fetch:
 *  - saved feed → 'saved'
 *  - a lane tab → 'lane|<laneId>'
 *  - a profile feed (userId present) → 'author|<userId>|<tab>'
 *  - hashtag/topic/custom scoped filters → their descriptor form
 *  - everything else → the FeedType used directly (for_you/following/explore/…)
 *
 * The lane branch comes BEFORE the author one because a lane is served by its own
 * descriptor and never by the author feed — it already knows its publisher.
 * Attributing its impressions to `author|<id>` would be silently wrong: nothing
 * fails, the ranking signal just lands on the wrong feed. A CHANNEL's page needs
 * no branch of its own: a channel is an Oxy account, so its page IS the author
 * feed of that account and `author|<id>` is the correct attribution.
 */
export function resolveFeedDescriptor(
  type: FeedType,
  userId?: string,
  filters?: FeedFilters,
): string {
  if (filters?.laneId) return `lane|${filters.laneId}`;
  if (filters?.topicContextId && filters.topicContextStatId) {
    return `topicstat|${filters.topicContextId}|${filters.topicContextStatId}`;
  }
  if (userId)
    return buildFeedDescriptor('author', userId, isAuthorFeedFilter(type) ? type : 'posts');
  if (filters?.hashtag) return `hashtag|${filters.hashtag}`;
  if (filters?.topic) return `topic|${filters.topic}`;
  if (filters?.customFeedId) return `custom|${filters.customFeedId}`;
  return type;
}

// A post must be ≥50% visible for at least this long before it counts as seen.
const MIN_VISIBLE_MS = 1000;

// The server accepts one dwell sample per counted view. Sending at 5s
// permanently truncated longer reads. Wait for hide/teardown or this deliberate
// 30s client measurement cap, without another impression or protocol change.
const MAX_MEASURED_DWELL_MS = 30_000;

interface PendingImpression {
  postUri: string;
  // Total accumulated visible time, summed across visible→hidden cycles.
  durationMs: number;
  // Wall-clock ms at which the post became (and is still) visible, or null
  // when it is currently hidden. Used to accrue the in-progress visible span.
  visibleSince: number | null;
  // Whether the post has crossed MIN_VISIBLE_MS and is eligible to report.
  qualified: boolean;
  // Whether the (single) impression has already been sent for this session.
  sent: boolean;
}

/**
 * Per-feed-instance impression + dwell tracker.
 *
 * Lifecycle: construct once per mounted feed, call `setVisible`/`setHidden` (web)
 * or `syncVisible` (native) as rows enter/leave the viewport, and `dispose` on
 * unmount. Reset (via a fresh instance, see `useFeedImpressionTracker`) when the
 * descriptor changes or the feed refreshes so a new feed session re-counts.
 *
 * Reporting model: an impression is sent EXACTLY ONCE per post per session, with
 * accumulated visible dwell, capped at 30s. It is emitted on scroll-away,
 * background/blur, teardown or the measurement cap, whichever comes first
 * after at least 1s of visibility. A resumed post never doubles its impression.
 */
export class FeedImpressionTracker {
  private readonly descriptor: string;
  // Live predicate gating whether an impression may be POSTed. Read at report
  // time (never cached) so a session that becomes reportable mid-flight — auth
  // landing via SSO restore — starts sending without recreating the tracker.
  // Defaults to always-report so non-auth-aware callers (and unit tests) behave
  // exactly as before.
  private readonly canReport: () => boolean;
  private readonly pending = new Map<string, PendingImpression>();
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private active = true;
  private readonly visible = new Set<string>();
  private disposed = false;

  constructor(descriptor: string, canReport: () => boolean = () => true) {
    this.descriptor = descriptor;
    this.canReport = canReport;
  }

  /** Mark a post as ≥50% visible (idempotent while it stays visible). */
  setVisible(postUri: string): void {
    if (this.disposed || !postUri) return;
    this.visible.add(postUri);
    const entry = this.pending.get(postUri);
    const now = Date.now();
    if (!entry) {
      this.pending.set(postUri, {
        postUri,
        durationMs: 0,
        visibleSince: this.active ? now : null,
        qualified: false,
        sent: false,
      });
      this.ensureSafetyTimer();
      return;
    }
    // Already tracked; only (re)start the visible span if it was hidden.
    if (this.active && entry.visibleSince === null && !entry.sent) {
      entry.visibleSince = now;
      this.ensureSafetyTimer();
    }
  }

  /**
   * Mark a post as no longer ≥50% visible: accrue its visible span and, if it
   * qualifies, report the FULL accumulated dwell once.
   */
  setHidden(postUri: string): void {
    if (this.disposed || !postUri) return;
    this.visible.delete(postUri);
    const entry = this.pending.get(postUri);
    if (!entry) return;
    this.accrue(entry, Date.now());
    this.report(entry);
  }

  /**
   * Reconcile the full set of currently-visible posts in one call (native:
   * `onViewableItemsChanged` gives the whole viewable set each change).
   * Posts newly visible are marked visible; previously-visible posts no longer
   * in the set are marked hidden.
   */
  syncVisible(visibleUris: string[]): void {
    if (this.disposed) return;
    const visibleSet = new Set(visibleUris);
    // Hide entries that dropped out of the viewable set.
    for (const entry of this.pending.values()) {
      if (!visibleSet.has(entry.postUri)) {
        this.setHidden(entry.postUri);
      }
    }
    // Show entries newly in the viewable set.
    for (const uri of visibleSet) {
      this.setVisible(uri);
    }
  }

  dispose(reportPending = true): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopSafetyTimer();
    // Final report: accrue any still-visible spans and emit what qualifies.
    const now = Date.now();
    for (const entry of this.pending.values()) {
      if (entry.visibleSince !== null) this.accrue(entry, now);
      if (reportPending) this.report(entry);
    }
    this.pending.clear();
    this.visible.clear();
    // The feed is going away, so there is no later flush to ride on — send
    // what is queued now rather than stranding this session's impressions.
    if (reportPending) flushFeedInteractions();
  }

  /** Pause the clock while preserving viewport membership for resume. */
  setActive(active: boolean): void {
    if (this.disposed || this.active === active) return;
    this.active = active;
    const now = Date.now();
    for (const entry of this.pending.values()) {
      if (!active) this.accrue(entry, now);
      else if (this.visible.has(entry.postUri) && !entry.sent) entry.visibleSince = now;
    }
    // A background/blur is the end of a viewing opportunity. Report its full
    // dwell now; a later resume still dedupes the impression within this session.
    if (!active) {
      for (const entry of this.pending.values()) this.report(entry);
      this.stopSafetyTimer();
      flushFeedInteractions();
    } else this.ensureSafetyTimer();
  }

  getVisibleUris(): string[] {
    return [...this.visible];
  }
  isActive(): boolean {
    return this.active;
  }

  private ensureSafetyTimer(): void {
    this.stopSafetyTimer();
    if (this.disposed || !this.active) return;
    let remaining = Infinity;
    const now = Date.now();
    // Only visible posts can have a running dwell span. The pending map also
    // retains hidden posts for deduplication and late-auth reporting, so its
    // size can grow throughout a long feed session.
    for (const postUri of this.visible) {
      const entry = this.pending.get(postUri);
      if (!entry || entry.sent || entry.visibleSince === null) continue;
      remaining = Math.min(
        remaining,
        MAX_MEASURED_DWELL_MS - entry.durationMs - Math.max(0, now - entry.visibleSince),
      );
    }
    if (Number.isFinite(remaining)) {
      this.safetyTimer = setTimeout(() => this.safetyFlush(), Math.max(1, remaining));
    }
  }

  private stopSafetyTimer(): void {
    if (this.safetyTimer !== null) clearTimeout(this.safetyTimer);
    this.safetyTimer = null;
  }

  // Fold the in-progress visible span (visibleSince → `now`) into the total,
  // end the span, and re-evaluate the MIN_VISIBLE_MS qualification gate.
  private accrue(entry: PendingImpression, now: number): void {
    if (entry.visibleSince !== null) {
      entry.durationMs = Math.min(
        MAX_MEASURED_DWELL_MS,
        entry.durationMs + Math.max(0, now - entry.visibleSince),
      );
      entry.visibleSince = null;
    }
    if (entry.durationMs >= MIN_VISIBLE_MS) entry.qualified = true;
  }

  private safetyFlush(): void {
    this.safetyTimer = null;
    if (this.disposed || !this.active) return;
    const now = Date.now();
    for (const entry of this.pending.values()) {
      if (entry.sent || entry.visibleSince === null) continue;
      this.accrue(entry, now);
      entry.visibleSince = now;
      if (entry.durationMs >= MAX_MEASURED_DWELL_MS) this.report(entry);
    }
    // Anonymous sessions must not poll indefinitely waiting for authentication.
    if (this.canReport()) this.ensureSafetyTimer();
  }

  // Emit the impression exactly once per post (with the accumulated dwell).
  // Queued, not sent: the batch goes out on the shared flush window, so a
  // screenful qualifying at once costs ONE request instead of one per row.
  private report(entry: PendingImpression): void {
    if (!entry.qualified || entry.sent) return;
    // Never POST telemetry for a viewer who cannot use the private API
    // (anonymous public browse, or auth still resolving): the endpoint would
    // 401 and an anonymous feed would loop failed requests + console errors.
    // Leave `sent` false so the impression is still emitted if the session
    // becomes reportable (auth lands mid-session) before this post disposes.
    if (!this.canReport()) return;
    entry.sent = true;
    enqueueInteraction({
      feedDescriptor: this.descriptor,
      postUri: entry.postUri,
      event: 'impression',
      durationMs: entry.durationMs,
    });
  }
}

/**
 * Own a {@link FeedImpressionTracker} for the lifetime of a feed session.
 *
 * A FRESH tracker is created whenever the impression session must reset — the
 * descriptor changes (different feed source) or `resetKey` changes (a refresh /
 * reload). The previous tracker is disposed first so its still-visible posts get
 * a final flush. Returns the live tracker through a ref-stable getter so render
 * code can read it without re-subscribing.
 */
export function useFeedImpressionTracker(
  descriptor: string,
  resetKey?: string | number,
  canReport = true,
  viewerId?: string,
): { current: FeedImpressionTracker } {
  const trackerRef = useRef<FeedImpressionTracker | null>(null);
  const viewerRef = useRef(viewerId);
  const descriptorRef = useRef(descriptor);
  // The session identity the current tracker was built for. A change in either
  // the descriptor or the reset key starts a new session.
  const sessionKeyRef = useRef<string>(`${descriptor}::${resetKey ?? ''}`);

  // Mirror the latest "may report" state into a ref and hand the tracker a
  // STABLE getter that reads it live. This keeps the tracker instance-stable
  // across auth-cold-boot flips (anon → authed): the same tracker simply starts
  // reporting once `canReport` becomes true, without a session reset that would
  // drop in-progress dwell.
  const canReportRef = useRef(canReport);
  const canReportGetterRef = useRef<() => boolean>(() => canReportRef.current);

  // Lazily create on first render so the very first viewable rows are tracked
  // even before any effect runs.
  if (trackerRef.current === null) {
    trackerRef.current = new FeedImpressionTracker(descriptor, canReportGetterRef.current);
  }

  // Recreate the tracker when the session identity changes (different feed
  // source or a refresh/reload). Disposing the old one flushes its outstanding
  // impressions before the new session begins. Done during render — guarded by
  // the session-key ref so it runs at most once per real change — so the new
  // tracker is live for this render's viewability callbacks (no missed first
  // page after a refresh).
  const sessionKey = `${descriptor}::${resetKey ?? ''}`;
  const viewerChanged = viewerRef.current !== viewerId;
  if (sessionKeyRef.current !== sessionKey || viewerChanged) {
    const sameDescriptor = descriptorRef.current === descriptor && !viewerChanged;
    const visible = sameDescriptor ? trackerRef.current.getVisibleUris() : [];
    const active = trackerRef.current.isActive();
    sessionKeyRef.current = sessionKey;
    // Never submit the outgoing account's pending observations with the new
    // account's credentials. No report is preferable to cross-account learning.
    if (viewerChanged) {
      pendingInteractions.length = 0;
      if (flushTimer !== null) clearTimeout(flushTimer);
      flushTimer = null;
    }
    trackerRef.current.dispose(!viewerChanged);
    viewerRef.current = viewerId;
    descriptorRef.current = descriptor;
    trackerRef.current = new FeedImpressionTracker(descriptor, canReportGetterRef.current);
    trackerRef.current.setActive(active);
    trackerRef.current.syncVisible(visible);
  }

  canReportRef.current = canReport;

  // Dispose on unmount so a navigated-away feed flushes and stops its timer.
  useEffect(
    () => () => {
      trackerRef.current?.dispose();
      trackerRef.current = null;
    },
    [],
  );

  return trackerRef as { current: FeedImpressionTracker };
}

/**
 * Emit a single, non-impression feed interaction (click/like/reply/boost/save).
 * Safe to call from a press handler.
 *
 * Goes through the SAME queue as impressions rather than sending immediately:
 * one path, one rate-limit budget, and a rapid tap sequence coalesces instead of
 * racing the limiter. These land as offline ranking signal, so arriving up to
 * one flush window later changes nothing; a feed teardown flushes early.
 */
export function reportFeedInteraction(
  feedDescriptor: string,
  postUri: string,
  event: Exclude<FeedInteractionEventName, 'impression'>,
): void {
  if (!feedDescriptor || !postUri) return;
  enqueueInteraction({ feedDescriptor, postUri, event });
}

/** Queue aggregate playback for the authenticated viewer who observed it. */
export function reportVideoPlayback(
  interaction: VideoPlaybackInteractionInput,
  viewerId: string,
): void {
  if (!feedService.isViewerSessionCurrent(viewerId)) return;
  enqueueInteraction(interaction, viewerId);
}

/**
 * Emit what a viewer did with a RECOMMENDATION CARD (impression/click/follow/
 * subscribe/use/dismiss/seeMore).
 *
 * Deliberately NOT routed through {@link reportFeedInteraction}: that path
 * requires a `postUri` and feeds post ranking, so a card event sent through it
 * would credit author/topic affinity with engagement that never touched a post.
 * Card events go to their own endpoint, where they land as counters.
 *
 * Fire-and-forget and FAIL-SILENT — a telemetry write must never break a render
 * or surface an error to the reader. It is called from press handlers and from
 * the impression Effect, so BOTH ways the transport can fail are handled: a
 * rejected promise (the network write, which `sendInterstitialEvent` already
 * swallows and debug-logs) and a synchronous throw before any promise exists,
 * which `.catch()` cannot see. Neither is silent — both are debug-logged, so a
 * blind spot in the card metrics stays diagnosable.
 */
export function reportInterstitialEvent(input: FeedInterstitialEventInput): void {
  // No descriptor (a card rendered outside a real feed) or no slot key: the
  // event could not be attributed to anything, so there is nothing to report.
  if (!input.feedDescriptor || !input.slotKey) return;

  const swallow = (error: unknown): void => {
    logger.debug('Interstitial event report failed', {
      event: input.event,
      kind: input.kind,
      error,
    });
  };

  try {
    feedService.sendInterstitialEvent(input).catch(swallow);
  } catch (error) {
    swallow(error);
  }
}

/**
 * Emit what a viewer did with a TRENDING TOPIC (`seen`/`click`), from whichever
 * surface showed it — the right rail, Explore, the history archive, search, or
 * the in-feed card.
 *
 * Its own endpoint, not the card one: `POST /feed/mtn/interstitial-events`
 * requires a valid `feedDescriptor`, and a trend pressed in the right rail or in
 * search is not in any feed at all. A trend pressed INSIDE the in-feed card is
 * therefore reported TWICE, deliberately — once as a card click
 * (`kind='trendingTopics'`, which compares that card against the other card
 * kinds) and once as a trend press (`surface='interstitial'`, which compares
 * that surface against the other places a trend is shown). The two have
 * different denominators; folding either into the other loses a question.
 *
 * Unlike card events, an ANONYMOUS report is kept: `/trending` is public and the
 * widget renders for signed-out visitors, so dropping them would bias the
 * metric. That is why the write goes out on the public client.
 *
 * Fire-and-forget and FAIL-SILENT, same as {@link reportInterstitialEvent}: both
 * ways the transport can fail are handled — a rejected promise (already
 * swallowed and debug-logged by `sendTrendEvent`) and a synchronous throw before
 * any promise exists, which `.catch()` cannot see.
 */
export function reportTrendEvent(input: TrendEventInput): void {
  const swallow = (error: unknown): void => {
    logger.debug('Trend event report failed', {
      event: input.event,
      surface: input.surface,
      error,
    });
  };

  try {
    trendingService.sendTrendEvent(input).catch(swallow);
  } catch (error) {
    swallow(error);
  }
}
