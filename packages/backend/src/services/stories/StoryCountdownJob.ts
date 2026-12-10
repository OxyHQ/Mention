/**
 * Story countdown reminders: when a countdown sticker ends, everyone who asked to be reminded hears
 * a `story_countdown` (its actor the story's author, its entity the story).
 *
 * Operational invariants (mirror the other schedulers):
 *  - Started ONLY by `startSchedulers()` on the elected leader, so one task tells each reader once.
 *  - Each tick reads at most {@link COUNTDOWN_BATCH} due reminders on its partial index and marks
 *    them told after writing their notifications, so a backlog drains over a few ticks.
 *  - Re-entrancy guarded: a run that outlasts its interval makes the next tick a no-op.
 *  - Every timer is unref'd, so the job never keeps the process alive.
 */

import {
  dueReminders,
  markRemindersNotified,
  type DueReminderRow,
} from '../../db/stories/stickerRepository';
import { logger } from '../../utils/logger';
import { createBatchNotifications } from '../../utils/notificationUtils';

/** A minute: a reminder lands within one of its countdown's end. */
export const COUNTDOWN_INTERVAL_MS = 60 * 1000;
/** Reminders one tick tells. */
export const COUNTDOWN_BATCH = 500;

export class StoryCountdownJob {
  private interval: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly deps: {
      due: (limit: number) => Promise<DueReminderRow[]>;
      notify: typeof createBatchNotifications;
      markNotified: typeof markRemindersNotified;
    } = {
      due: dueReminders,
      notify: createBatchNotifications,
      markNotified: markRemindersNotified,
    },
  ) {}

  /** Start the leader-gated tick. Idempotent. */
  start(): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      void this.runOnce();
    }, COUNTDOWN_INTERVAL_MS);
    this.interval.unref?.();
    logger.info('[StoryCountdownJob] started (leader-gated countdown reminders)');
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  /** Tell every due reminder of one batch. Never throws; how many were told, for the tests. */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const due = await this.deps.due(COUNTDOWN_BATCH);
      if (due.length === 0) return 0;
      await this.deps.notify(
        due
          .filter((reminder) => reminder.userId !== reminder.authorId)
          .map((reminder) => ({
            recipientId: reminder.userId,
            actorId: reminder.authorId,
            type: 'story_countdown' as const,
            entityId: reminder.storyId,
            entityType: 'story' as const,
          })),
      );
      await this.deps.markNotified(due);
      return due.length;
    } catch (error) {
      logger.error('[StoryCountdownJob] run failed', error);
      return 0;
    } finally {
      this.running = false;
    }
  }
}

export const storyCountdownJob = new StoryCountdownJob();
