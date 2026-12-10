/**
 * Story stickers' acts (docs/api.mdx "Stories" → "Stickers"): a vote on a poll, a slide of an emoji
 * slider, an answer to a question, a reminder of a countdown; the author's list of who responded;
 * an "Add yours" sticker's chain of stories.
 *
 * Every act goes through `visibleStory`, so a reader can do nothing to a sticker on a story they
 * could not open (blocks, a private profile, the story's audience); the author cannot respond to
 * their own. Who responded is the author's alone, and the author never sees someone they can no
 * longer see. Each response tells the author's open apps at once (`story:sticker`, their own
 * `user:<id>` room on `/notifications`).
 */

import {
  MAX_STORY_ANSWER_LENGTH,
  MAX_STORY_ANSWERS_PER_READER,
  STORY_STICKER_EVENT,
  type PostUser,
  type StoryAddYoursResponse,
  type StoryStickerEvent,
  type StoryStickerResponsesResponse,
  type StoryStickerState,
} from '@mention/shared-types';
import {
  addYoursOf,
  countAnswersBy,
  deleteReminder,
  findOverlay,
  hideAnswer,
  insertAnswer,
  insertPollVote,
  insertReminder,
  insertSliderValue,
  responsesOf,
  stickerAggregatesOf,
} from '../../db/stories/stickerRepository';
import {
  findActiveStories,
  overlaysOf,
  type StoryOverlayRow,
  type StoryRow,
} from '../../db/stories/storyRepository';
import { getRuntimeSocketServer } from '../../runtime/socketServer';
import { ApiError } from '../../utils/error';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { logger } from '../../utils/logger';
import { createNotification } from '../../utils/notificationUtils';
import { profilesVisibleTo } from '../../utils/privacyHelpers';
import { safetyRequesterFor } from '../../utils/safetyRequester';
import { stickerStateFor, words } from './stickerRules';
import { hydrateStories, visibleStories, visibleStory, type StoryReader } from './storyService';

/** Responses one author's list shows. */
const RESPONSES_PAGE = 200;
/** Stories one "Add yours" chain shows. */
const ADD_YOURS_PAGE = 50;

function notFound(): never {
  throw new ApiError(404, 'Sticker not found', 'STICKER_NOT_FOUND');
}

function bad(message: string, code = 'INVALID_STICKER_RESPONSE'): never {
  throw new ApiError(400, message, code);
}

/**
 * The sticker `overlayId` of kind `kind` on a story up now that the reader may see and did not
 * write; a 404 for any the reader may not see.
 */
async function respondable(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  kind: StoryOverlayRow['kind'],
): Promise<{ story: StoryRow; overlay: StoryOverlayRow }> {
  const story = await visibleStory(reader, storyId);
  const overlay = (await overlaysOf([story.id])).find((row) => row.id === overlayId);
  if (!overlay || overlay.kind !== kind) notFound();
  if (story.oxyUserId === reader.viewerId) bad('You cannot respond to your own story');
  return { story, overlay };
}

/** The sticker's state as `viewerId` may know it (the author when `isOwn`). */
async function stateOf(
  viewerId: string,
  overlay: StoryOverlayRow,
  isOwn: boolean,
): Promise<StoryStickerState> {
  const aggregates = await stickerAggregatesOf(viewerId, [overlay]);
  return stickerStateFor(overlay, isOwn, aggregates) ?? {};
}

/** Tell the author's open apps that a sticker of theirs changed. Never throws. */
export async function emitStickerToAuthor(
  story: StoryRow,
  overlay: StoryOverlayRow,
): Promise<void> {
  try {
    const io = getRuntimeSocketServer();
    if (!io) return;
    const payload: StoryStickerEvent = {
      storyId: story.id,
      overlayId: overlay.id,
      state: await stateOf(story.oxyUserId, overlay, true),
    };
    io.of('/notifications').to(`user:${story.oxyUserId}`).emit(STORY_STICKER_EVENT, payload);
  } catch (error) {
    logger.warn('[Stories] Sticker event failed', { storyId: story.id, error });
  }
}

/** `POST /stories/:id/stickers/:overlayId/vote`: one vote per reader, never changed. */
export async function voteOnPoll(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  option: unknown,
): Promise<StoryStickerState> {
  const { story, overlay } = await respondable(reader, storyId, overlayId, 'poll');
  const options = overlay.data?.poll?.options.length ?? 0;
  if (typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option >= options) {
    bad(`option must be one of the poll's ${options} options`);
  }
  const vote = await insertPollVote(overlay.id, reader.viewerId, option);
  if (!vote.inserted && vote.option !== option) {
    throw new ApiError(409, 'You already voted on this poll', 'ALREADY_RESPONDED');
  }
  if (vote.inserted) void emitStickerToAuthor(story, overlay);
  return stateOf(reader.viewerId, overlay, false);
}

/** `POST /stories/:id/stickers/:overlayId/slide`: one slide per reader, never changed. */
export async function slideSlider(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  value: unknown,
): Promise<StoryStickerState> {
  const { story, overlay } = await respondable(reader, storyId, overlayId, 'slider');
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    bad('value must be between 0 and 1');
  }
  const slid = await insertSliderValue(overlay.id, reader.viewerId, value);
  if (!slid.inserted && slid.value !== value) {
    throw new ApiError(409, 'You already answered this slider', 'ALREADY_RESPONDED');
  }
  if (slid.inserted) void emitStickerToAuthor(story, overlay);
  return stateOf(reader.viewerId, overlay, false);
}

/**
 * `POST /stories/:id/stickers/:overlayId/answers`: an answer to a question, a few per reader; the
 * author hears a `story_answer`. A question that already carries a shared answer takes none.
 */
export async function answerQuestion(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  text: unknown,
): Promise<StoryStickerState> {
  const { story, overlay } = await respondable(reader, storyId, overlayId, 'question');
  if (overlay.data?.question?.answer) bad('This question is a shared answer');
  const body = words(text, 'text', MAX_STORY_ANSWER_LENGTH);
  if (!body) bad('An answer needs its text');
  if ((await countAnswersBy(overlay.id, reader.viewerId)) >= MAX_STORY_ANSWERS_PER_READER) {
    throw new ApiError(429, 'Too many answers to this question', 'ANSWER_LIMIT');
  }
  await insertAnswer(overlay.id, reader.viewerId, body);
  void emitStickerToAuthor(story, overlay);
  void createNotification({
    recipientId: story.oxyUserId,
    actorId: reader.viewerId,
    type: 'story_answer',
    entityId: story.id,
    entityType: 'story',
  }).catch((error) => logger.error('[Stories] Answer notification failed', { error }));
  return stateOf(reader.viewerId, overlay, false);
}

/** `PUT` / `DELETE /stories/:id/stickers/:overlayId/reminder`: hear when the countdown ends. */
export async function setCountdownReminder(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  on: boolean,
): Promise<StoryStickerState> {
  const { overlay } = await respondable(reader, storyId, overlayId, 'countdown');
  const endsAt = Date.parse(overlay.data?.countdown?.endsAt ?? '');
  if (!Number.isFinite(endsAt)) notFound();
  if (on) {
    if (endsAt <= Date.now()) bad('This countdown has ended', 'COUNTDOWN_ENDED');
    await insertReminder(overlay.id, reader.viewerId, new Date(endsAt));
  } else {
    await deleteReminder(overlay.id, reader.viewerId);
  }
  return stateOf(reader.viewerId, overlay, false);
}

/** The author's own sticker, on a story up now or in their archive; a 404 for anyone else. */
async function ownSticker(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
): Promise<StoryOverlayRow> {
  const found = await findOverlay(overlayId);
  if (!found || found.story.id !== storyId || found.story.oxyUserId !== reader.viewerId) {
    notFound();
  }
  return found.overlay;
}

/**
 * `GET /stories/:id/stickers/:overlayId/responses`: who voted, slid, answered or asked to be
 * reminded, newest first; the author's own sticker only, without anyone the author can no longer
 * see.
 */
export async function stickerResponses(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
): Promise<StoryStickerResponsesResponse> {
  const overlay = await ownSticker(reader, storyId, overlayId);
  const { rows, total } = await responsesOf(overlay, RESPONSES_PAGE);
  const ids = [...new Set(rows.map((row) => row.userId))];
  const [visible, profiles] = await Promise.all([
    ids.length > 0
      ? profilesVisibleTo(safetyRequesterFor(reader.req), ids)
      : Promise.resolve(new Set<string>()),
    resolveKnownUsers(ids),
  ]);
  return {
    total,
    responses: rows.flatMap((row) => {
      const user: PostUser | undefined = profiles.get(row.userId);
      if (!user || !visible.has(row.userId)) return [];
      return [
        {
          id: row.id,
          user,
          ...(row.option !== undefined ? { option: row.option } : {}),
          ...(row.value !== undefined ? { value: row.value } : {}),
          ...(row.text !== undefined ? { text: row.text } : {}),
          createdAt: row.createdAt.toISOString(),
        },
      ];
    }),
  };
}

/** `DELETE /stories/:id/stickers/:overlayId/responses/:responseId`: the author puts an answer away. */
export async function hideStickerResponse(
  reader: StoryReader,
  storyId: string,
  overlayId: string,
  responseId: string,
): Promise<void> {
  const overlay = await ownSticker(reader, storyId, overlayId);
  if (overlay.kind !== 'question' || !(await hideAnswer(overlay.id, responseId))) {
    throw new ApiError(404, 'Response not found', 'RESPONSE_NOT_FOUND');
  }
}

/**
 * `GET /stories/stickers/:overlayId/add-yours`: an "Add yours" prompt and the stories up now that
 * answer it, newest first, each one the reader may see. The prompt's story itself may have come
 * down: its prompt stays readable to those its audience and its author's profile still admit.
 */
export async function addYoursChain(
  reader: StoryReader,
  overlayId: string,
): Promise<StoryAddYoursResponse> {
  const found = await findOverlay(overlayId);
  if (found?.overlay.kind !== 'add_yours') notFound();
  const [promptStory] = await visibleStories(reader, [found.story]);
  if (!promptStory) notFound();
  const { storyIds, total } = await addYoursOf(overlayId, ADD_YOURS_PAGE);
  const rows = await visibleStories(reader, await findActiveStories(storyIds));
  const order = new Map(storyIds.map((id, index) => [id, index]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const [items, profiles] = await Promise.all([
    hydrateStories(reader, rows),
    resolveKnownUsers([found.story.oxyUserId, ...rows.map((row) => row.oxyUserId)]),
  ]);
  const author = profiles.get(found.story.oxyUserId);
  if (!author) notFound();
  return {
    prompt: {
      storyId: found.story.id,
      overlayId,
      text: found.overlay.text ?? '',
      variant: found.overlay.data?.addYours?.variant ?? 'prompt',
      user: author,
    },
    responses: items.flatMap((story, index) => {
      const user = profiles.get(rows[index].oxyUserId);
      return user ? [{ story, user }] : [];
    }),
    total,
  };
}
