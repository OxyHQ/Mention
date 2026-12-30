import { z } from 'zod/v4';
import { api, formatApiError } from '../lib/api-client.js';
import { normalizeVisibility, unwrapApiResponse, unwrapData } from '../lib/api-response.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import { formatPost } from '../lib/formatters.js';
import { buildPostContentPayload, resolveMediaInputs } from '../lib/resolve-media.js';
import {
  articleInputSchema,
  attachmentDescriptorSchema,
  audienceLanguagesSchema,
  eventInputSchema,
  filmSlugSchema,
  laneIdSchema,
  languageVariantsSchema,
  locationInputSchema,
  mediaInputSchema,
  pollInputSchema,
  podcastInputSchema,
  postMetadataSchema,
  replyPermissionSchema,
  roomInputSchema,
  sourceLinkSchema,
  threadPostSchema,
  visibilitySchema,
} from '../lib/post-content-schema.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';

const createPostFields = {
  text: z.string().optional().describe('The text content of the post'),
  media: z
    .array(mediaInputSchema)
    .max(10)
    .optional()
    .describe('Images/videos — fileId, url, or base64'),
  poll: pollInputSchema.optional(),
  location: locationInputSchema.optional(),
  sources: z.array(sourceLinkSchema).max(5).optional(),
  article: articleInputSchema.optional(),
  event: eventInputSchema.optional(),
  room: roomInputSchema.optional(),
  podcast: podcastInputSchema.optional(),
  attachments: z.array(attachmentDescriptorSchema).optional(),
  variants: languageVariantsSchema,
  laneId: laneIdSchema,
  visibility: visibilitySchema,
  hashtags: z.array(z.string()).optional().describe('Hashtags (without # prefix)'),
  mentions: z.array(z.string()).optional().describe('User IDs to mention'),
  parentPostId: z.string().optional().describe('ID of the post to reply to'),
  status: z.enum(['published', 'draft', 'scheduled']).optional(),
  scheduledFor: z.string().optional().describe('ISO date for scheduled posts'),
  replyPermission: replyPermissionSchema,
  reviewReplies: z.boolean().optional(),
  quotesDisabled: z.boolean().optional(),
  collaboratorIds: z
    .array(z.string())
    .optional()
    .describe('Oxy user IDs of local collaborators to invite (max 5)'),
  collaboratorHandles: z
    .array(z.string())
    .optional()
    .describe('Mention @handles of local collaborators to invite (max 5 total with IDs)'),
  metadata: postMetadataSchema.optional(),
  audienceLanguages: audienceLanguagesSchema,
  filmSlug: filmSlugSchema,
};

/** Language targeting: one of the two ways, never both (the API refuses both with a 400 too). */
const AUDIENCE_AND_FILM_ERROR = 'Send either audienceLanguages or filmSlug, not both.';

function sendsAudienceAndFilm(entry: { audienceLanguages?: unknown; filmSlug?: unknown }): boolean {
  return entry.audienceLanguages != null && entry.filmSlug != null;
}

/** `variants[0]` IS the primary body, so a second body in `text` would be silently dropped. */
const TEXT_AND_VARIANTS_ERROR =
  'Send either text or variants, not both: the first variant is the primary body.';

function sendsTextAndVariants(content: { text?: string; variants?: unknown[] }): boolean {
  return content.text !== undefined && content.variants !== undefined;
}

const collaboratorFields = {
  collaboratorIds: createPostFields.collaboratorIds,
  collaboratorHandles: createPostFields.collaboratorHandles,
};

export function registerPostsTools(server: MentionToolRegistrar): void {
  server.tool(
    'create-post',
    'Create a new post on Mention with optional media, poll, article, event, room, podcast, location, sources, and collaborators (requires authorization). Invite up to 5 local users via collaboratorIds or collaboratorHandles; invitees accept through their own authorized account connection. To publish the same post in several languages, pass variants (e.g. [{tag:"es",text:"…"},{tag:"en",text:"…"}]) instead of text; the first is the primary. File it into one of your lanes with laneId. To show the post in feeds and search only to readers of certain languages, pass audienceLanguages (e.g. ["es"]; ["zxx"] for a wordless video or photo, shown to everyone) or filmSlug (a Mention Watch film\'s audience); it still federates as usual.',
    createPostFields,
    withAuthGuard(async (args) => {
      if (sendsTextAndVariants(args)) {
        return {
          content: [{ type: 'text' as const, text: TEXT_AND_VARIANTS_ERROR }],
          isError: true,
        };
      }
      if (sendsAudienceAndFilm(args)) {
        return {
          content: [{ type: 'text' as const, text: AUDIENCE_AND_FILM_ERROR }],
          isError: true,
        };
      }
      try {
        const content = await buildPostContentPayload({
          ...(args.text !== undefined ? { text: args.text } : {}),
          ...(args.media ? { media: args.media } : {}),
          ...(args.poll ? { poll: args.poll } : {}),
          ...(args.location ? { location: args.location } : {}),
          ...(args.sources ? { sources: args.sources } : {}),
          ...(args.article ? { article: args.article } : {}),
          ...(args.event ? { event: args.event } : {}),
          ...(args.room ? { room: args.room } : {}),
          ...(args.podcast ? { podcast: args.podcast } : {}),
          ...(args.attachments ? { attachments: args.attachments } : {}),
          ...(args.variants ? { variants: args.variants } : {}),
        });

        const body: Record<string, unknown> = { content };
        if (args.laneId) body.laneId = args.laneId;
        const vis = normalizeVisibility(args.visibility);
        if (vis) body.visibility = vis;
        if (args.hashtags) body.hashtags = args.hashtags;
        if (args.mentions) body.mentions = args.mentions;
        if (args.parentPostId) body.parentPostId = args.parentPostId;
        if (args.status) body.status = args.status;
        if (args.scheduledFor) body.scheduledFor = args.scheduledFor;
        if (args.replyPermission) body.replyPermission = args.replyPermission;
        if (args.reviewReplies !== undefined) body.reviewReplies = args.reviewReplies;
        if (args.quotesDisabled !== undefined) body.quotesDisabled = args.quotesDisabled;
        if (args.collaboratorIds) body.collaboratorIds = args.collaboratorIds;
        if (args.collaboratorHandles) body.collaboratorHandles = args.collaboratorHandles;
        if (args.metadata) body.metadata = args.metadata;
        if (args.audienceLanguages) body.audienceLanguages = args.audienceLanguages;
        if (args.filmSlug) body.filmSlug = args.filmSlug;

        const result = await api.post('/posts', body);
        const post = unwrapApiResponse(result);
        return {
          content: [
            { type: 'text' as const, text: `Post created successfully.\n\n${formatPost(post)}` },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'create-thread',
    "Create a multi-post thread with full attachment support per post (requires authorization). Collaborators are not supported on threads. Each post can be targeted at readers of certain languages with audienceLanguages (or a Mention Watch film's audience with filmSlug), exactly as in create-post.",
    {
      posts: z.array(threadPostSchema).min(2),
      mode: z
        .enum(['thread', 'beast'])
        .optional()
        .describe('thread = linked chain (default); beast = separate posts'),
    },
    withAuthGuard(async ({ posts, mode }) => {
      if (posts.some((post) => sendsTextAndVariants(post.content))) {
        return {
          content: [{ type: 'text' as const, text: TEXT_AND_VARIANTS_ERROR }],
          isError: true,
        };
      }
      if (posts.some(sendsAudienceAndFilm)) {
        return {
          content: [{ type: 'text' as const, text: AUDIENCE_AND_FILM_ERROR }],
          isError: true,
        };
      }
      try {
        const wirePosts = await Promise.all(
          posts.map(async (post) => {
            const content = await buildPostContentPayload(post.content);
            const entry: Record<string, unknown> = { content };
            if (post.laneId) entry.laneId = post.laneId;
            const vis = normalizeVisibility(post.visibility);
            if (vis) entry.visibility = vis;
            if (post.hashtags) entry.hashtags = post.hashtags;
            if (post.mentions) entry.mentions = post.mentions;
            if (post.replyPermission) entry.replyPermission = post.replyPermission;
            if (post.reviewReplies !== undefined) entry.reviewReplies = post.reviewReplies;
            if (post.quotesDisabled !== undefined) entry.quotesDisabled = post.quotesDisabled;
            if (post.metadata) entry.metadata = post.metadata;
            if (post.audienceLanguages) entry.audienceLanguages = post.audienceLanguages;
            if (post.filmSlug) entry.filmSlug = post.filmSlug;
            return entry;
          }),
        );

        const result = await api.post('/posts/thread', {
          mode: mode ?? 'thread',
          posts: wirePosts,
        });
        const resultObj = unwrapApiResponse<Record<string, unknown>>(result);
        const threadPosts = Array.isArray(resultObj.posts) ? resultObj.posts : [resultObj];
        const formatted = threadPosts
          .map((p: Record<string, unknown>) => formatPost(p))
          .join('\n\n---\n\n');
        return {
          content: [
            {
              type: 'text' as const,
              text: `Thread created (${threadPosts.length} posts).\n\n${formatted}`,
            },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'get-post',
    'Get a single post by ID (uses public feed hydration when available).',
    { id: z.string().describe('The post ID') },
    async ({ id }) => {
      try {
        const result = await api.get(`/feed/item/${encodeURIComponent(id)}`);
        return {
          content: [{ type: 'text' as const, text: formatPost(result as Record<string, unknown>) }],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    },
  );

  server.tool(
    'update-post',
    'Update an existing post including media, sources, language variants, audience languages and collaborators within the 30-minute edit window (requires authorization). To change or add language versions send variants (replaces all author variants; the first is the primary) instead of text; editing the primary body drops machine translations. Retarget who feeds and search show the post to with audienceLanguages (an empty list clears it, making the post shown to everyone again) or filmSlug.',
    {
      id: z.string(),
      text: z.string().optional(),
      variants: languageVariantsSchema,
      media: z.array(mediaInputSchema).max(10).optional(),
      sources: z.array(sourceLinkSchema).max(5).optional(),
      visibility: visibilitySchema,
      hashtags: z.array(z.string()).optional(),
      audienceLanguages: z
        .array(z.string().min(1).max(35))
        .max(10)
        .optional()
        .describe(
          'Retarget the post at readers of these languages (BCP-47; "zxx" or "und" for everyone). ' +
            'An empty list clears the targeting. Send this or filmSlug, not both.',
        ),
      filmSlug: filmSlugSchema,
      ...collaboratorFields,
    },
    withAuthGuard(
      async ({
        id,
        text,
        variants,
        media,
        sources,
        visibility,
        hashtags,
        audienceLanguages,
        filmSlug,
        collaboratorIds,
        collaboratorHandles,
      }) => {
        if (text !== undefined && variants !== undefined) {
          return {
            content: [{ type: 'text' as const, text: TEXT_AND_VARIANTS_ERROR }],
            isError: true,
          };
        }
        if (sendsAudienceAndFilm({ audienceLanguages, filmSlug })) {
          return {
            content: [{ type: 'text' as const, text: AUDIENCE_AND_FILM_ERROR }],
            isError: true,
          };
        }
        try {
          const body: Record<string, unknown> = {};
          const content: Record<string, unknown> = {};
          if (text !== undefined) content.text = text;
          if (variants !== undefined) content.variants = variants;
          if (media !== undefined) {
            content.media = await resolveMediaInputs(media);
          }
          if (sources) content.sources = sources;
          if (Object.keys(content).length > 0) body.content = content;

          const vis = normalizeVisibility(visibility);
          if (vis) body.visibility = vis;
          if (hashtags) body.hashtags = hashtags;
          // `[]` is sent as-is: it clears the targeting.
          if (audienceLanguages !== undefined) body.audienceLanguages = audienceLanguages;
          if (filmSlug) body.filmSlug = filmSlug;

          if (collaboratorIds) body.collaboratorIds = collaboratorIds;
          if (collaboratorHandles) body.collaboratorHandles = collaboratorHandles;

          const result = await api.put(`/posts/${encodeURIComponent(id)}`, body);
          const post = unwrapApiResponse(result);
          return {
            content: [{ type: 'text' as const, text: `Post updated.\n\n${formatPost(post)}` }],
          };
        } catch (error) {
          return {
            content: [{ type: 'text' as const, text: formatApiError(error) }],
            isError: true,
          };
        }
      },
    ),
  );

  server.tool(
    'schedule-post',
    'Schedule or reschedule one of your existing drafts or scheduled posts, or return it to drafts, keeping the same ID (requires authorization). Scheduled threads are changed together.',
    {
      id: z.string().describe('Existing draft or scheduled post ID'),
      status: z
        .enum(['scheduled', 'draft'])
        .describe(
          'scheduled to schedule or reschedule, draft to cancel the schedule and keep the post',
        ),
      scheduledFor: z.iso
        .datetime({
          offset: true,
          message: 'scheduledFor must be an ISO 8601 date-time with a time zone',
        })
        .optional()
        .describe(
          'Future ISO 8601 date-time with a time zone, required for scheduled and omitted for draft',
        ),
    },
    withAuthGuard(async ({ id, status, scheduledFor }) => {
      if (status === 'scheduled' && !scheduledFor) {
        return {
          content: [{ type: 'text', text: 'scheduledFor is required when status is scheduled.' }],
          isError: true,
        };
      }
      if (
        scheduledFor !== undefined &&
        (status === 'draft' || Date.parse(scheduledFor) <= Date.now())
      ) {
        const text =
          status === 'draft'
            ? 'Omit scheduledFor when returning a post to draft.'
            : 'scheduledFor must be in the future.';
        return { content: [{ type: 'text', text }], isError: true };
      }

      try {
        const result = await api.patch(`/posts/${encodeURIComponent(id)}/schedule`, {
          status,
          scheduledFor,
        });
        const post = unwrapApiResponse<{
          id: string;
          status: 'scheduled' | 'draft';
          scheduledFor: string | null;
        }>(result);
        const text =
          post.status === 'scheduled'
            ? `[${post.id}] Status: scheduled\nScheduled for: ${post.scheduledFor}`
            : `[${post.id}] Status: draft\nSchedule cleared.`;
        return { content: [{ type: 'text', text }] };
      } catch (error) {
        return { content: [{ type: 'text', text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'move-post-to-lane',
    'Move one of your top-level posts into one of your lanes, or out of any lane with laneId null (requires authorization).',
    {
      id: z.string().describe('Post ID'),
      laneId: z
        .string()
        .nullable()
        .describe(
          'Id of one of your lanes (see list-lanes), or null to remove the post from its lane',
        ),
    },
    withAuthGuard(async ({ id, laneId }) => {
      try {
        const result = await api.patch(`/posts/${encodeURIComponent(id)}/lane`, { laneId });
        const moved = unwrapData<{ lane?: { name?: string } | null }>(result);
        const text = moved.lane?.name
          ? `Post ${id} moved to lane "${moved.lane.name}".`
          : `Post ${id} removed from its lane.`;
        return { content: [{ type: 'text' as const, text }] };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'accept-collab-invite',
    'Accept a pending collaboration invite on a post as the account bound to this connection (requires authorization).',
    { id: z.string().describe('Post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        const result = await api.post(`/posts/${encodeURIComponent(id)}/collaborators/accept`);
        const post = unwrapApiResponse(result);
        return {
          content: [
            {
              type: 'text' as const,
              text: `Collaboration invite accepted.\n\n${formatPost(post)}`,
            },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'decline-collab-invite',
    'Decline a pending collaboration invite on a post (requires authorization).',
    { id: z.string().describe('Post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        await api.post(`/posts/${encodeURIComponent(id)}/collaborators/decline`);
        return {
          content: [
            { type: 'text' as const, text: `Collaboration invite declined for post ${id}.` },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'stop-collab-sharing',
    'Stop sharing a collaborative post from your profile (requires authorization; accepted collaborator only).',
    { id: z.string().describe('Post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        const result = await api.post(
          `/posts/${encodeURIComponent(id)}/collaborators/stop-sharing`,
        );
        const post = unwrapApiResponse(result);
        return {
          content: [
            { type: 'text' as const, text: `Stopped sharing post.\n\n${formatPost(post)}` },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'delete-post',
    'Delete a post (requires authorization).',
    { id: z.string() },
    withAuthGuard(async ({ id }) => {
      try {
        await api.delete(`/posts/${encodeURIComponent(id)}`);
        return { content: [{ type: 'text' as const, text: `Post ${id} deleted successfully.` }] };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'publish-post-now',
    'Publish one of your drafts or scheduled posts immediately instead of waiting for its scheduled time (requires authorization). To return a scheduled post to drafts, use schedule-post with status draft.',
    { id: z.string().describe('Draft or scheduled post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        const result = await api.post(`/posts/${encodeURIComponent(id)}/publish`);
        const post = unwrapApiResponse(result);
        return {
          content: [{ type: 'text' as const, text: `Post published.\n\n${formatPost(post)}` }],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'pin-post',
    'Pin one of your posts to the top of your profile (requires authorization). Undo with unpin-post.',
    { id: z.string().describe('Post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        await api.patch(`/posts/${encodeURIComponent(id)}/settings`, { isPinned: true });
        return { content: [{ type: 'text' as const, text: `Post ${id} pinned to your profile.` }] };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'unpin-post',
    'Unpin a post from your profile (requires authorization).',
    { id: z.string().describe('Post ID') },
    withAuthGuard(async ({ id }) => {
      try {
        await api.patch(`/posts/${encodeURIComponent(id)}/settings`, { isPinned: false });
        return { content: [{ type: 'text' as const, text: `Post ${id} unpinned.` }] };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'update-post-settings',
    'Change who may reply to or quote one of your posts, whether replies wait for your review, and whether its like and boost counts are hidden (requires authorization). Every setting can be changed back the same way, with no edit window.',
    {
      id: z.string().describe('Post ID'),
      replyPermission: replyPermissionSchema,
      reviewReplies: z.boolean().optional().describe('Hold new replies for your approval'),
      quotesDisabled: z.boolean().optional().describe('Stop others from quoting this post'),
      hideEngagementCounts: z
        .boolean()
        .optional()
        .describe('Hide like and boost counts from others'),
    },
    withAuthGuard(
      async ({ id, replyPermission, reviewReplies, quotesDisabled, hideEngagementCounts }) => {
        // `undefined` members are dropped by the JSON encoding.
        const body = { replyPermission, reviewReplies, quotesDisabled, hideEngagementCounts };
        if (Object.values(body).every((value) => value === undefined)) {
          return {
            content: [
              { type: 'text' as const, text: 'Nothing to change: pass at least one setting.' },
            ],
            isError: true,
          };
        }
        try {
          const result = await api.patch<Record<string, unknown>>(
            `/posts/${encodeURIComponent(id)}/settings`,
            body,
          );
          const lines = [
            `Settings for post ${id} updated.`,
            `Replies: ${Array.isArray(result.replyPermission) && result.replyPermission.length > 0 ? result.replyPermission.join(', ') : 'anyone'}`,
            `Review replies: ${result.reviewReplies === true ? 'yes' : 'no'}`,
            `Quotes disabled: ${result.quotesDisabled === true ? 'yes' : 'no'}`,
            `Counts hidden: ${result.hideEngagementCounts === true ? 'yes' : 'no'}`,
          ];
          return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
        } catch (error) {
          return {
            content: [{ type: 'text' as const, text: formatApiError(error) }],
            isError: true,
          };
        }
      },
    ),
  );

  server.tool(
    'get-drafts',
    'Get your draft posts (requires authorization).',
    {
      limit: z.number().optional(),
      cursor: z.string().optional(),
    },
    withAuthGuard(async ({ limit, cursor }) => {
      try {
        const query: Record<string, string | number | boolean | undefined> = {};
        if (limit) query.limit = limit;
        if (cursor) query.cursor = cursor;

        const result = await api.get('/posts/drafts', query);
        const resultObj = result as Record<string, unknown>;
        const posts = Array.isArray(resultObj.posts) ? resultObj.posts : [];
        if (posts.length === 0) {
          return { content: [{ type: 'text' as const, text: 'No drafts found.' }] };
        }
        const formatted = posts
          .map((p: Record<string, unknown>) => formatPost(p))
          .join('\n\n---\n\n');
        return {
          content: [{ type: 'text' as const, text: `Drafts (${posts.length}):\n\n${formatted}` }],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'get-scheduled-posts',
    'Get your scheduled posts and their scheduled publish times (requires authorization).',
    {
      limit: z.number().optional(),
      cursor: z.string().optional(),
    },
    withAuthGuard(async ({ limit, cursor }) => {
      try {
        const query: Record<string, string | number | boolean | undefined> = {};
        if (limit) query.limit = limit;
        if (cursor) query.cursor = cursor;

        const result = await api.get('/posts/scheduled', query);
        const resultObj = result as Record<string, unknown>;
        const posts = Array.isArray(resultObj.posts) ? resultObj.posts : [];
        if (posts.length === 0) {
          return { content: [{ type: 'text' as const, text: 'No scheduled posts found.' }] };
        }
        const formatted = posts
          .map((p: Record<string, unknown>) => formatPost(p))
          .join('\n\n---\n\n');
        return {
          content: [
            { type: 'text' as const, text: `Scheduled posts (${posts.length}):\n\n${formatted}` },
          ],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );

  server.tool(
    'get-saved-posts',
    'Get your saved (bookmarked) posts (requires authorization).',
    {
      limit: z.number().optional(),
      cursor: z
        .string()
        .optional()
        .describe('nextCursor from the previous page; preferred over page'),
      page: z.number().optional(),
      search: z.string().optional(),
      folder: z.string().optional(),
    },
    withAuthGuard(async ({ limit, cursor, page, search, folder }) => {
      try {
        const query: Record<string, string | number | boolean | undefined> = {};
        if (limit) query.limit = limit;
        if (cursor) query.cursor = cursor;
        else if (page) query.page = page;
        if (search) query.search = search;
        if (folder) query.folder = folder;

        const result = await api.get('/posts/saved', query);
        const resultObj = result as Record<string, unknown>;
        const posts = Array.isArray(resultObj.posts) ? resultObj.posts : [];
        if (posts.length === 0) {
          return {
            content: [{ type: 'text' as const, text: 'No saved posts found.' }],
            structuredContent: resultObj,
          };
        }
        const formatted = posts
          .map((p: Record<string, unknown>) => formatPost(p))
          .join('\n\n---\n\n');
        return {
          content: [
            { type: 'text' as const, text: `Saved posts (${posts.length}):\n\n${formatted}` },
          ],
          structuredContent: resultObj,
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );
}
