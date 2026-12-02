import { MAX_VIDEO_PLAYBACK_MS } from '@mention/shared-types/feed';

// Expo emits the playhead every 250ms. Reject gaps rather than treating a
// delayed JS callback, a background tab or a stalled decoder as playback.
const MAX_SAMPLE_GAP_MS = 750;
const SEEK_TOLERANCE_MS = 125;

/** Counts first-pass media progress, with no reads or timers of its own. */
export class VideoPlaybackMeasurement {
  private last?: { timeMs: number; positionMs: number };
  private highWaterMs = 0;
  private playedMs = 0;
  private activeMs = 0;
  private finished = false;
  private durationMs?: number;

  constructor(initialDurationSec?: number) {
    this.setDuration(initialDurationSec);
  }

  setDuration(seconds: number | undefined): void {
    if (seconds === undefined) return;
    const durationMs = Math.round(seconds * 1000);
    if (durationMs > 0 && durationMs <= MAX_VIDEO_PLAYBACK_MS) this.durationMs = durationMs;
  }

  interrupt(): void {
    this.last = undefined;
  }

  sample(seconds: number, timeMs: number, playbackRate = 1): void {
    if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(timeMs) || this.finished)
      return;
    const positionMs = Math.min(seconds * 1000, this.durationMs ?? MAX_VIDEO_PLAYBACK_MS);
    const previous = this.last;
    this.last = { timeMs, positionMs };
    if (!previous) return;

    // Native can report playToEnd directly. Web looped media never fires an
    // ended event, so recognize the wrap between two uninterrupted samples.
    const durationMs = this.durationMs;
    if (
      durationMs !== undefined &&
      positionMs < previous.positionMs &&
      previous.positionMs >= durationMs * 0.75 &&
      positionMs <= durationMs * 0.25
    ) {
      this.end(timeMs, playbackRate, previous);
      return;
    }

    this.addPlayed(previous, positionMs, timeMs, playbackRate);
  }

  end(timeMs: number, playbackRate: number, previous = this.last): void {
    if (this.finished) return;
    this.finished = true;
    if (previous && this.durationMs !== undefined) {
      this.addPlayed(previous, this.durationMs, timeMs, playbackRate);
    }
  }

  summary(): { playedMs: number; activeMs: number; mediaDurationMs?: number } {
    return {
      playedMs: Math.round(Math.min(this.playedMs, this.durationMs ?? MAX_VIDEO_PLAYBACK_MS)),
      activeMs: Math.round(Math.min(this.activeMs, MAX_VIDEO_PLAYBACK_MS)),
      mediaDurationMs: this.durationMs,
    };
  }

  private addPlayed(
    previous: NonNullable<VideoPlaybackMeasurement['last']>,
    positionMs: number,
    timeMs: number,
    playbackRate: number,
  ): void {
    const elapsedMs = timeMs - previous.timeMs;
    const positionDeltaMs = positionMs - previous.positionMs;
    const budgetMs = elapsedMs * playbackRate;
    if (
      elapsedMs <= 0 ||
      elapsedMs > MAX_SAMPLE_GAP_MS ||
      !Number.isFinite(budgetMs) ||
      budgetMs <= 0 ||
      positionDeltaMs <= 0 ||
      positionDeltaMs > budgetMs + SEEK_TOLERANCE_MS
    ) {
      return;
    }
    // After a backward seek, replayed portions cannot simulate a completion.
    const freshMs = Math.max(0, positionMs - Math.max(previous.positionMs, this.highWaterMs));
    this.highWaterMs = Math.max(this.highWaterMs, positionMs);
    const acceptedMs = Math.min(freshMs, budgetMs);
    this.playedMs += acceptedMs;
    this.activeMs += acceptedMs / playbackRate;
  }
}
