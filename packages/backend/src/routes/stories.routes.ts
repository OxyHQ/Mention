/**
 * `/stories` (authenticated): the tray, a person's stories, making and deleting one, seen state,
 * "Seen by", likes, reactions, replies, close friends and story mutes; the reader's archive and
 * everyone's highlights; one story, and its stickers' acts and responses. docs/api.mdx "Stories"
 * and "Highlights"; the rules are in `services/stories/storyService.ts`,
 * `services/stories/stickerService.ts` and `services/stories/highlightService.ts`.
 */

import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import type {
  CreateStoryResponse,
  StoryArchiveResponse,
  StoryHighlightResponse,
  StoryHighlightsResponse,
  StoryPeopleResponse,
  StoryAddYoursResponse,
  StoryReplyResponse,
  StoryResponse,
  StoryStickerResponsesResponse,
  StoryStickerStateResponse,
  StoryTrayResponse,
  StoryUserResponse,
  StoryViewersResponse,
} from '@mention/shared-types';
import {
  addCloseFriend,
  createStory,
  deleteStory,
  likeStory,
  listCloseFriends,
  listStoryMutes,
  markSeen,
  muteStories,
  reactToStory,
  removeCloseFriend,
  replyToStory,
  storiesOfUser,
  storyTray,
  storyWithReel,
  storyViewers,
  unlikeStory,
  unmuteStories,
  type StoryReader,
} from '../services/stories/storyService';
import {
  createHighlight,
  deleteHighlight,
  highlightFor,
  highlightsOfUser,
  storyArchive,
  updateHighlight,
} from '../services/stories/highlightService';
import {
  addYoursChain,
  answerQuestion,
  hideStickerResponse,
  setCountdownReminder,
  slideSlider,
  stickerResponses,
  voteOnPoll,
} from '../services/stories/stickerService';
import { config } from '../config';
import { postViewRateLimiter } from '../middleware/security';
import { ApiError } from '../utils/error';
import { logger } from '../utils/logger';

const router = Router();

/** A path parameter as one string, or none (Express 5 types them `string | string[]`). */
function param(req: AuthRequest, name: string): string | undefined {
  const value = req.params[name];
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : undefined;
}

/**
 * Run `handler` for the signed-in reader: 401 without one, 400 without the path's id, an
 * `ApiError` as its status and code, anything else a logged 500.
 */
function handle(
  action: string,
  handler: (reader: StoryReader, req: AuthRequest, res: Response) => Promise<unknown>,
) {
  return async (req: AuthRequest, res: Response) => {
    const viewerId = req.user?.id;
    if (!viewerId) return res.status(401).json({ message: 'Unauthorized' });
    try {
      await handler({ viewerId, req }, req, res);
    } catch (error) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({ message: error.message, code: error.code });
      }
      logger.error(`[Stories] ${action} failed`, { viewerId, error });
      return res.status(500).json({ message: `Error: ${action}` });
    }
  };
}

function requiredParam(req: AuthRequest, name: string): string {
  const value = param(req, name);
  if (!value) throw new ApiError(400, `${name} is required`, 'INVALID_PARAMETER');
  return value;
}

router.get(
  '/tray',
  handle('reading the tray', async (reader, _req, res) => {
    const body: StoryTrayResponse = { users: await storyTray(reader) };
    res.json(body);
  }),
);

router.get(
  '/users/:userId',
  handle("reading a person's stories", async (reader, req, res) => {
    const body: StoryUserResponse = {
      stories: await storiesOfUser(reader, requiredParam(req, 'userId')),
    };
    res.json(body);
  }),
);

router.get(
  '/archive',
  handle('reading the archive', async (reader, req, res) => {
    const body: StoryArchiveResponse = await storyArchive(reader, req.query.cursor);
    res.json(body);
  }),
);

router.get(
  '/highlights/users/:userId',
  handle("reading a person's highlights", async (reader, req, res) => {
    const body: StoryHighlightsResponse = {
      highlights: await highlightsOfUser(reader, requiredParam(req, 'userId')),
    };
    res.json(body);
  }),
);

router.post(
  '/highlights',
  handle('creating a highlight', async (reader, req, res) => {
    const body: StoryHighlightResponse = await createHighlight(reader, req.body ?? {});
    res.status(201).json(body);
  }),
);

router.get(
  '/highlights/:id',
  handle('reading a highlight', async (reader, req, res) => {
    const body: StoryHighlightResponse = await highlightFor(reader, requiredParam(req, 'id'));
    res.json(body);
  }),
);

router.patch(
  '/highlights/:id',
  handle('editing a highlight', async (reader, req, res) => {
    const body: StoryHighlightResponse = await updateHighlight(
      reader,
      requiredParam(req, 'id'),
      req.body ?? {},
    );
    res.json(body);
  }),
);

router.delete(
  '/highlights/:id',
  handle('deleting a highlight', async (reader, req, res) => {
    await deleteHighlight(reader, requiredParam(req, 'id'));
    res.status(204).end();
  }),
);

router.post(
  '/seen',
  handle('marking stories seen', async (reader, req, res) => {
    res.json({ marked: await markSeen(reader, req.body?.ids) });
  }),
);

router.get(
  '/close-friends',
  handle('listing close friends', async (reader, _req, res) => {
    const body: StoryPeopleResponse = { users: await listCloseFriends(reader) };
    res.json(body);
  }),
);

router.post(
  '/close-friends/:userId',
  handle('adding a close friend', async (reader, req, res) => {
    await addCloseFriend(reader, requiredParam(req, 'userId'));
    res.status(204).end();
  }),
);

router.delete(
  '/close-friends/:userId',
  handle('removing a close friend', async (reader, req, res) => {
    await removeCloseFriend(reader, requiredParam(req, 'userId'));
    res.status(204).end();
  }),
);

router.get(
  '/mutes',
  handle('listing story mutes', async (reader, _req, res) => {
    const body: StoryPeopleResponse = { users: await listStoryMutes(reader) };
    res.json(body);
  }),
);

router.post(
  '/mutes/:userId',
  handle('muting stories', async (reader, req, res) => {
    await muteStories(reader, requiredParam(req, 'userId'));
    res.status(204).end();
  }),
);

router.delete(
  '/mutes/:userId',
  handle('unmuting stories', async (reader, req, res) => {
    await unmuteStories(reader, requiredParam(req, 'userId'));
    res.status(204).end();
  }),
);

router.post(
  '/',
  handle('creating a story', async (reader, req, res) => {
    const body: CreateStoryResponse = { story: await createStory(reader, req.body ?? {}) };
    res.status(201).json(body);
  }),
);

router.delete(
  '/:id',
  handle('deleting a story', async (reader, req, res) => {
    await deleteStory(reader, requiredParam(req, 'id'));
    res.status(204).end();
  }),
);

router.get(
  '/:id/viewers',
  handle("reading a story's viewers", async (reader, req, res) => {
    const body: StoryViewersResponse = await storyViewers(
      reader,
      requiredParam(req, 'id'),
      req.query.cursor,
    );
    res.json(body);
  }),
);

router.post(
  '/:id/like',
  handle('liking a story', async (reader, req, res) => {
    await likeStory(reader, requiredParam(req, 'id'));
    res.status(204).end();
  }),
);

router.delete(
  '/:id/like',
  handle('unliking a story', async (reader, req, res) => {
    await unlikeStory(reader, requiredParam(req, 'id'));
    res.status(204).end();
  }),
);

router.post(
  '/:id/reactions',
  handle('reacting to a story', async (reader, req, res) => {
    await reactToStory(reader, requiredParam(req, 'id'), req.body?.emoji);
    res.status(204).end();
  }),
);

router.post(
  '/:id/replies',
  handle('replying to a story', async (reader, req, res) => {
    const body: StoryReplyResponse = {
      postId: await replyToStory(reader, requiredParam(req, 'id'), req.body?.text),
    };
    res.status(201).json(body);
  }),
);

// Stickers: a reader's acts (through the story's own read gate) and the author's responses.

router.get(
  '/stickers/:overlayId/add-yours',
  handle('reading an "Add yours" chain', async (reader, req, res) => {
    const body: StoryAddYoursResponse = await addYoursChain(
      reader,
      requiredParam(req, 'overlayId'),
    );
    res.json(body);
  }),
);

router.post(
  '/:id/stickers/:overlayId/vote',
  handle('voting on a story poll', async (reader, req, res) => {
    const body: StoryStickerStateResponse = {
      state: await voteOnPoll(
        reader,
        requiredParam(req, 'id'),
        requiredParam(req, 'overlayId'),
        req.body?.option,
      ),
    };
    res.json(body);
  }),
);

router.post(
  '/:id/stickers/:overlayId/slide',
  handle('answering a story slider', async (reader, req, res) => {
    const body: StoryStickerStateResponse = {
      state: await slideSlider(
        reader,
        requiredParam(req, 'id'),
        requiredParam(req, 'overlayId'),
        req.body?.value,
      ),
    };
    res.json(body);
  }),
);

router.post(
  '/:id/stickers/:overlayId/answers',
  handle('answering a story question', async (reader, req, res) => {
    const body: StoryStickerStateResponse = {
      state: await answerQuestion(
        reader,
        requiredParam(req, 'id'),
        requiredParam(req, 'overlayId'),
        req.body?.text,
      ),
    };
    res.status(201).json(body);
  }),
);

router.get(
  '/:id/stickers/:overlayId/responses',
  handle("reading a sticker's responses", async (reader, req, res) => {
    const body: StoryStickerResponsesResponse = await stickerResponses(
      reader,
      requiredParam(req, 'id'),
      requiredParam(req, 'overlayId'),
    );
    res.json(body);
  }),
);

router.delete(
  '/:id/stickers/:overlayId/responses/:responseId',
  handle('hiding a sticker response', async (reader, req, res) => {
    await hideStickerResponse(
      reader,
      requiredParam(req, 'id'),
      requiredParam(req, 'overlayId'),
      requiredParam(req, 'responseId'),
    );
    res.status(204).end();
  }),
);

router.put(
  '/:id/stickers/:overlayId/reminder',
  handle('setting a countdown reminder', async (reader, req, res) => {
    const body: StoryStickerStateResponse = {
      state: await setCountdownReminder(
        reader,
        requiredParam(req, 'id'),
        requiredParam(req, 'overlayId'),
        true,
      ),
    };
    res.json(body);
  }),
);

router.delete(
  '/:id/stickers/:overlayId/reminder',
  handle('removing a countdown reminder', async (reader, req, res) => {
    const body: StoryStickerStateResponse = {
      state: await setCountdownReminder(
        reader,
        requiredParam(req, 'id'),
        requiredParam(req, 'overlayId'),
        false,
      ),
    };
    res.json(body);
  }),
);

// Last of the reads: every literal path above (/tray, /archive, /close-friends…) is matched first.
router.get(
  '/:id',
  handle('reading a story', async (reader, req, res) => {
    const body: StoryResponse = await storyWithReel(reader, requiredParam(req, 'id'));
    res.json(body);
  }),
);

export default router;

/** A story's id as the database writes it (a UUID): anything else under `/stories/` is one of the signed-in routes. */
const STORY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const storyViewRateLimiters = config.runtime.isProduction ? [postViewRateLimiter] : [];

/**
 * `GET /stories/:id` for a reader who is signed out, mounted on the public API ahead of the signed-in routes, as a post's detail is:
 * a story for everyone from a public profile, with its author's reel (`storyWithReel` with no reader: Oxy decides the profile for an
 * anonymous reader, and neither a followers' nor a close friends' story is read). A signed-in reader, and every other path, goes on
 * to the signed-in router (`next('router')`), so `/stories/tray` and the rest answer as they always did.
 */
export const publicStoriesRouter = Router();
publicStoriesRouter.get(
  '/:id',
  (req: AuthRequest, _res: Response, next) => {
    const id = param(req, 'id');
    return req.user?.id || !id || !STORY_ID.test(id) ? next('router') : next();
  },
  ...storyViewRateLimiters,
  async (req: AuthRequest, res: Response) => {
    try {
      const body: StoryResponse = await storyWithReel(
        { viewerId: '', req },
        requiredParam(req, 'id'),
      );
      return res.json(body);
    } catch (error) {
      if (error instanceof ApiError) {
        return res.status(error.statusCode).json({ message: error.message, code: error.code });
      }
      logger.error('[Stories] reading a story signed out failed', { error });
      return res.status(500).json({ message: 'Error: reading a story' });
    }
  },
);
