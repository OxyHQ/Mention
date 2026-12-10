/**
 * Every read and write of readers' responses to story stickers (`db/schema/stories.ts`): poll
 * votes, slider values, question answers, countdown reminders, "Add yours" answers and reveal
 * unlocks. Who may do and see what is decided by `services/stories/stickerService.ts`.
 */

import { and, asc, avg, count, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import {
  stories,
  storyAddYours,
  storyCountdownReminders,
  storyOverlays,
  storyPollVotes,
  storyQuestionAnswers,
  storyRevealUnlocks,
  storySliderValues,
} from '../schema/stories';
import type { StoryOverlayRow, StoryRow } from './storyRepository';

/** What every reader may know, and what one reader did, about a set of stickers. */
export interface StickerAggregates {
  /** Poll votes per overlay, per option. */
  pollCounts: Map<string, number[]>;
  /** The reader's vote per poll overlay. */
  pollVoted: Map<string, number>;
  /** Slider average and count per overlay. */
  slider: Map<string, { average: number; count: number }>;
  /** The reader's value per slider overlay. */
  sliderValue: Map<string, number>;
  /** Visible answers per question overlay. */
  answerCounts: Map<string, number>;
  /** Question overlays the reader answered. */
  answered: Set<string>;
  /** Reminders per countdown overlay. */
  reminderCounts: Map<string, number>;
  /** Countdown overlays the reader asked to be reminded of. */
  reminded: Set<string>;
  /** Stories that answered each "Add yours" overlay. */
  addYoursCounts: Map<string, number>;
}

function idsOf(overlays: readonly StoryOverlayRow[], kind: StoryOverlayRow['kind']): string[] {
  return overlays.filter((overlay) => overlay.kind === kind).map((overlay) => overlay.id);
}

/** The counts behind `overlays`' interactive stickers, and what `readerId` did with them. */
export async function stickerAggregatesOf(
  readerId: string,
  overlays: readonly StoryOverlayRow[],
): Promise<StickerAggregates> {
  const polls = idsOf(overlays, 'poll');
  const sliders = idsOf(overlays, 'slider');
  const questions = idsOf(overlays, 'question');
  const countdowns = idsOf(overlays, 'countdown');
  const addYours = idsOf(overlays, 'add_yours');
  const db = getDb();
  const none = Promise.resolve([]);
  const [
    pollRows,
    votedRows,
    sliderRows,
    valueRows,
    answerRows,
    answeredRows,
    reminderRows,
    remindedRows,
    addYoursRows,
  ] = await Promise.all([
    polls.length > 0
      ? db
          .select({
            overlayId: storyPollVotes.overlayId,
            option: storyPollVotes.option,
            value: count(),
          })
          .from(storyPollVotes)
          .where(inArray(storyPollVotes.overlayId, polls))
          .groupBy(storyPollVotes.overlayId, storyPollVotes.option)
      : none,
    polls.length > 0
      ? db
          .select({ overlayId: storyPollVotes.overlayId, option: storyPollVotes.option })
          .from(storyPollVotes)
          .where(
            and(inArray(storyPollVotes.overlayId, polls), eq(storyPollVotes.oxyUserId, readerId)),
          )
      : none,
    sliders.length > 0
      ? db
          .select({
            overlayId: storySliderValues.overlayId,
            average: avg(storySliderValues.value),
            value: count(),
          })
          .from(storySliderValues)
          .where(inArray(storySliderValues.overlayId, sliders))
          .groupBy(storySliderValues.overlayId)
      : none,
    sliders.length > 0
      ? db
          .select({ overlayId: storySliderValues.overlayId, value: storySliderValues.value })
          .from(storySliderValues)
          .where(
            and(
              inArray(storySliderValues.overlayId, sliders),
              eq(storySliderValues.oxyUserId, readerId),
            ),
          )
      : none,
    questions.length > 0
      ? db
          .select({ overlayId: storyQuestionAnswers.overlayId, value: count() })
          .from(storyQuestionAnswers)
          .where(
            and(
              inArray(storyQuestionAnswers.overlayId, questions),
              eq(storyQuestionAnswers.hidden, false),
            ),
          )
          .groupBy(storyQuestionAnswers.overlayId)
      : none,
    questions.length > 0
      ? db
          .selectDistinct({ overlayId: storyQuestionAnswers.overlayId })
          .from(storyQuestionAnswers)
          .where(
            and(
              inArray(storyQuestionAnswers.overlayId, questions),
              eq(storyQuestionAnswers.oxyUserId, readerId),
            ),
          )
      : none,
    countdowns.length > 0
      ? db
          .select({ overlayId: storyCountdownReminders.overlayId, value: count() })
          .from(storyCountdownReminders)
          .where(inArray(storyCountdownReminders.overlayId, countdowns))
          .groupBy(storyCountdownReminders.overlayId)
      : none,
    countdowns.length > 0
      ? db
          .select({ overlayId: storyCountdownReminders.overlayId })
          .from(storyCountdownReminders)
          .where(
            and(
              inArray(storyCountdownReminders.overlayId, countdowns),
              eq(storyCountdownReminders.oxyUserId, readerId),
            ),
          )
      : none,
    addYours.length > 0
      ? db
          .select({ overlayId: storyAddYours.overlayId, value: count() })
          .from(storyAddYours)
          .where(inArray(storyAddYours.overlayId, addYours))
          .groupBy(storyAddYours.overlayId)
      : none,
  ]);

  const optionsOf = new Map(
    overlays.map((overlay) => [overlay.id, overlay.data?.poll?.options.length ?? 0]),
  );
  const pollCounts = new Map<string, number[]>();
  for (const id of polls) pollCounts.set(id, new Array(optionsOf.get(id) ?? 0).fill(0));
  for (const row of pollRows as { overlayId: string; option: number; value: number }[]) {
    const tally = pollCounts.get(row.overlayId);
    if (tally && row.option < tally.length) tally[row.option] = row.value;
  }
  return {
    pollCounts,
    pollVoted: new Map(
      (votedRows as { overlayId: string; option: number }[]).map((row) => [
        row.overlayId,
        row.option,
      ]),
    ),
    slider: new Map(
      (sliderRows as { overlayId: string; average: string | null; value: number }[]).map((row) => [
        row.overlayId,
        { average: Number(row.average ?? 0), count: row.value },
      ]),
    ),
    sliderValue: new Map(
      (valueRows as { overlayId: string; value: number }[]).map((row) => [
        row.overlayId,
        row.value,
      ]),
    ),
    answerCounts: new Map(
      (answerRows as { overlayId: string; value: number }[]).map((row) => [
        row.overlayId,
        row.value,
      ]),
    ),
    answered: new Set((answeredRows as { overlayId: string }[]).map((row) => row.overlayId)),
    reminderCounts: new Map(
      (reminderRows as { overlayId: string; value: number }[]).map((row) => [
        row.overlayId,
        row.value,
      ]),
    ),
    reminded: new Set((remindedRows as { overlayId: string }[]).map((row) => row.overlayId)),
    addYoursCounts: new Map(
      (addYoursRows as { overlayId: string; value: number }[]).map((row) => [
        row.overlayId,
        row.value,
      ]),
    ),
  };
}

/** One overlay and the story it is on (up now or not). */
export async function findOverlay(
  overlayId: string,
): Promise<{ overlay: StoryOverlayRow; story: StoryRow } | undefined> {
  const [row] = await getDb()
    .select({ overlay: storyOverlays, story: stories })
    .from(storyOverlays)
    .innerJoin(stories, eq(stories.id, storyOverlays.storyId))
    .where(eq(storyOverlays.id, overlayId))
    .limit(1);
  return row;
}

/** Record `userId`'s vote; the option already stored when they voted before. */
export async function insertPollVote(
  overlayId: string,
  userId: string,
  option: number,
): Promise<{ inserted: boolean; option: number }> {
  const db = getDb();
  const rows = await db
    .insert(storyPollVotes)
    .values({ overlayId, oxyUserId: userId, option })
    .onConflictDoNothing({ target: [storyPollVotes.overlayId, storyPollVotes.oxyUserId] })
    .returning({ option: storyPollVotes.option });
  if (rows.length > 0) return { inserted: true, option };
  const [existing] = await db
    .select({ option: storyPollVotes.option })
    .from(storyPollVotes)
    .where(and(eq(storyPollVotes.overlayId, overlayId), eq(storyPollVotes.oxyUserId, userId)));
  return { inserted: false, option: existing?.option ?? option };
}

/** Record where `userId` left the slider; the value already stored when they slid before. */
export async function insertSliderValue(
  overlayId: string,
  userId: string,
  value: number,
): Promise<{ inserted: boolean; value: number }> {
  const db = getDb();
  const rows = await db
    .insert(storySliderValues)
    .values({ overlayId, oxyUserId: userId, value })
    .onConflictDoNothing({ target: [storySliderValues.overlayId, storySliderValues.oxyUserId] })
    .returning({ value: storySliderValues.value });
  if (rows.length > 0) return { inserted: true, value };
  const [existing] = await db
    .select({ value: storySliderValues.value })
    .from(storySliderValues)
    .where(
      and(eq(storySliderValues.overlayId, overlayId), eq(storySliderValues.oxyUserId, userId)),
    );
  return { inserted: false, value: existing?.value ?? value };
}

/** How many answers `userId` sent to one question. */
export async function countAnswersBy(overlayId: string, userId: string): Promise<number> {
  const [row] = await getDb()
    .select({ value: count() })
    .from(storyQuestionAnswers)
    .where(
      and(
        eq(storyQuestionAnswers.overlayId, overlayId),
        eq(storyQuestionAnswers.oxyUserId, userId),
      ),
    );
  return row?.value ?? 0;
}

export async function insertAnswer(overlayId: string, userId: string, text: string): Promise<void> {
  await getDb().insert(storyQuestionAnswers).values({ overlayId, oxyUserId: userId, text });
}

/** Put one answer away from the author's list; whether it was there. */
export async function hideAnswer(overlayId: string, answerId: string): Promise<boolean> {
  const rows = await getDb()
    .update(storyQuestionAnswers)
    .set({ hidden: true })
    .where(
      and(eq(storyQuestionAnswers.id, answerId), eq(storyQuestionAnswers.overlayId, overlayId)),
    )
    .returning({ id: storyQuestionAnswers.id });
  return rows.length > 0;
}

export async function insertReminder(
  overlayId: string,
  userId: string,
  endsAt: Date,
): Promise<void> {
  await getDb()
    .insert(storyCountdownReminders)
    .values({ overlayId, oxyUserId: userId, endsAt })
    .onConflictDoNothing({
      target: [storyCountdownReminders.overlayId, storyCountdownReminders.oxyUserId],
    });
}

export async function deleteReminder(overlayId: string, userId: string): Promise<void> {
  await getDb()
    .delete(storyCountdownReminders)
    .where(
      and(
        eq(storyCountdownReminders.overlayId, overlayId),
        eq(storyCountdownReminders.oxyUserId, userId),
      ),
    );
}

/** One response row as the author's list reads it. */
export interface StickerResponseRow {
  id: string;
  userId: string;
  option?: number;
  value?: number;
  text?: string;
  createdAt: Date;
}

/** The responses to one sticker, newest first, at most `limit`, and how many there are. */
export async function responsesOf(
  overlay: StoryOverlayRow,
  limit: number,
): Promise<{ rows: StickerResponseRow[]; total: number }> {
  const db = getDb();
  if (overlay.kind === 'poll') {
    const where = eq(storyPollVotes.overlayId, overlay.id);
    const [rows, [total]] = await Promise.all([
      db
        .select()
        .from(storyPollVotes)
        .where(where)
        .orderBy(desc(storyPollVotes.createdAt))
        .limit(limit),
      db.select({ value: count() }).from(storyPollVotes).where(where),
    ]);
    return {
      rows: rows.map((row) => ({
        id: `${row.overlayId}:${row.oxyUserId}`,
        userId: row.oxyUserId,
        option: row.option,
        createdAt: row.createdAt,
      })),
      total: total?.value ?? 0,
    };
  }
  if (overlay.kind === 'slider') {
    const where = eq(storySliderValues.overlayId, overlay.id);
    const [rows, [total]] = await Promise.all([
      db
        .select()
        .from(storySliderValues)
        .where(where)
        .orderBy(desc(storySliderValues.createdAt))
        .limit(limit),
      db.select({ value: count() }).from(storySliderValues).where(where),
    ]);
    return {
      rows: rows.map((row) => ({
        id: `${row.overlayId}:${row.oxyUserId}`,
        userId: row.oxyUserId,
        value: row.value,
        createdAt: row.createdAt,
      })),
      total: total?.value ?? 0,
    };
  }
  if (overlay.kind === 'question') {
    const where = and(
      eq(storyQuestionAnswers.overlayId, overlay.id),
      eq(storyQuestionAnswers.hidden, false),
    );
    const [rows, [total]] = await Promise.all([
      db
        .select()
        .from(storyQuestionAnswers)
        .where(where)
        .orderBy(desc(storyQuestionAnswers.createdAt), desc(storyQuestionAnswers.id))
        .limit(limit),
      db.select({ value: count() }).from(storyQuestionAnswers).where(where),
    ]);
    return {
      rows: rows.map((row) => ({
        id: row.id,
        userId: row.oxyUserId,
        text: row.text,
        createdAt: row.createdAt,
      })),
      total: total?.value ?? 0,
    };
  }
  if (overlay.kind === 'countdown') {
    const where = eq(storyCountdownReminders.overlayId, overlay.id);
    const [rows, [total]] = await Promise.all([
      db
        .select()
        .from(storyCountdownReminders)
        .where(where)
        .orderBy(desc(storyCountdownReminders.createdAt))
        .limit(limit),
      db.select({ value: count() }).from(storyCountdownReminders).where(where),
    ]);
    return {
      rows: rows.map((row) => ({
        id: `${row.overlayId}:${row.oxyUserId}`,
        userId: row.oxyUserId,
        createdAt: row.createdAt,
      })),
      total: total?.value ?? 0,
    };
  }
  return { rows: [], total: 0 };
}

/** The stories that answered one "Add yours" sticker, newest first, and how many there are. */
export async function addYoursOf(
  overlayId: string,
  limit: number,
): Promise<{ storyIds: string[]; total: number }> {
  const db = getDb();
  const where = eq(storyAddYours.overlayId, overlayId);
  const [rows, [total]] = await Promise.all([
    db
      .select({ storyId: storyAddYours.responseStoryId })
      .from(storyAddYours)
      .where(where)
      .orderBy(desc(storyAddYours.createdAt))
      .limit(limit),
    db.select({ value: count() }).from(storyAddYours).where(where),
  ]);
  return { storyIds: rows.map((row) => row.storyId), total: total?.value ?? 0 };
}

/** For each of `storyIds` that answers an "Add yours", the prompt it answers. */
export async function promptsAnsweredBy(
  storyIds: readonly string[],
): Promise<Map<string, { overlayId: string; storyId: string; prompt: string; authorId: string }>> {
  if (storyIds.length === 0) return new Map();
  const rows = await getDb()
    .select({
      responseStoryId: storyAddYours.responseStoryId,
      overlayId: storyOverlays.id,
      storyId: storyOverlays.storyId,
      prompt: storyOverlays.text,
      authorId: stories.oxyUserId,
    })
    .from(storyAddYours)
    .innerJoin(storyOverlays, eq(storyOverlays.id, storyAddYours.overlayId))
    .innerJoin(stories, eq(stories.id, storyOverlays.storyId))
    .where(inArray(storyAddYours.responseStoryId, [...storyIds]));
  return new Map(
    rows.map((row) => [
      row.responseStoryId,
      {
        overlayId: row.overlayId,
        storyId: row.storyId,
        prompt: row.prompt ?? '',
        authorId: row.authorId,
      },
    ]),
  );
}

/** Among `storyIds`, the ones `userId` unlocked. */
export async function unlockedBy(
  userId: string,
  storyIds: readonly string[],
): Promise<Set<string>> {
  if (storyIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ storyId: storyRevealUnlocks.storyId })
    .from(storyRevealUnlocks)
    .where(
      and(
        eq(storyRevealUnlocks.oxyUserId, userId),
        inArray(storyRevealUnlocks.storyId, [...storyIds]),
      ),
    );
  return new Set(rows.map((row) => row.storyId));
}

export async function insertUnlock(storyId: string, userId: string): Promise<void> {
  await getDb()
    .insert(storyRevealUnlocks)
    .values({ storyId, oxyUserId: userId })
    .onConflictDoNothing({ target: [storyRevealUnlocks.storyId, storyRevealUnlocks.oxyUserId] });
}

/** One countdown reminder that is due: who asked, and whose story it is on. */
export interface DueReminderRow {
  overlayId: string;
  userId: string;
  storyId: string;
  authorId: string;
}

/** Up to `limit` reminders whose countdown has ended and nobody has been told of, oldest end first. */
export async function dueReminders(limit: number, now = new Date()): Promise<DueReminderRow[]> {
  return getDb()
    .select({
      overlayId: storyCountdownReminders.overlayId,
      userId: storyCountdownReminders.oxyUserId,
      storyId: storyOverlays.storyId,
      authorId: stories.oxyUserId,
    })
    .from(storyCountdownReminders)
    .innerJoin(storyOverlays, eq(storyOverlays.id, storyCountdownReminders.overlayId))
    .innerJoin(stories, eq(stories.id, storyOverlays.storyId))
    .where(
      and(isNull(storyCountdownReminders.notifiedAt), lte(storyCountdownReminders.endsAt, now)),
    )
    .orderBy(asc(storyCountdownReminders.endsAt))
    .limit(limit);
}

/** Mark `reminders` told. */
export async function markRemindersNotified(
  reminders: readonly { overlayId: string; userId: string }[],
): Promise<void> {
  if (reminders.length === 0) return;
  const pairs = sql.join(
    reminders.map((reminder) => sql`(${reminder.overlayId}, ${reminder.userId})`),
    sql`, `,
  );
  await getDb()
    .update(storyCountdownReminders)
    .set({ notifiedAt: sql`now()` })
    .where(
      sql`(${storyCountdownReminders.overlayId}, ${storyCountdownReminders.oxyUserId}) in (${pairs})`,
    );
}
