import { z } from 'zod/v4';
import { api, formatApiError } from '../lib/api-client.js';
import { unwrapData } from '../lib/api-response.js';
import { withAuthGuard } from '../lib/auth-guard.js';
import type { MentionToolRegistrar } from '../lib/tool-registry.js';

/** A field of the profile Mention may present differently from the Oxy account. */
type FieldPatch<T> = { source: 'oxy' } | { source: 'app'; value: T };

/** `null` returns a field to the Oxy account's value; a value sets Mention's own. */
function fieldPatch<T>(value: T | null | undefined): FieldPatch<T> | undefined {
  if (value === undefined) return undefined;
  return value === null ? { source: 'oxy' } : { source: 'app', value };
}

interface AppProfileAnswer {
  profile?: {
    displayName?: string | null;
    avatar?: string | null;
    bio?: string | null;
    links?: Array<{ url: string; title?: string }>;
  };
  source?: Record<string, 'oxy' | 'app'>;
}

/** What an edit left the profile showing, field by field, and where each value comes from. */
function describeAppProfile(answer: AppProfileAnswer): string {
  const profile = answer.profile ?? {};
  const origin = (field: string) => (answer.source?.[field] === 'app' ? 'Mention' : 'Oxy account');
  const links = (profile.links ?? []).map((link) =>
    link.title ? `${link.title} (${link.url})` : link.url,
  );
  return [
    'Your Mention profile now shows:',
    `Display name: ${profile.displayName ?? '(none)'} [${origin('displayName')}]`,
    `Avatar: ${profile.avatar ?? '(none)'} [${origin('avatar')}]`,
    `Bio: ${profile.bio ?? '(none)'} [${origin('bio')}]`,
    `Links: ${links.length > 0 ? links.join(', ') : '(none)'} [${origin('links')}]`,
  ].join('\n');
}

export function registerProfileTools(server: MentionToolRegistrar): void {
  server.tool(
    'get-profile',
    'Get public profile design data for a Mention user by Oxy user ID.',
    {
      userId: z.string().describe('Oxy user ID'),
    },
    async ({ userId }) => {
      try {
        const result = await api.get(`/profile/design/${encodeURIComponent(userId)}`);
        const profile = result as Record<string, unknown>;
        const handle = profile.username || profile.handle || 'unknown';
        const displayName = profile.displayName || profile.name || handle;
        const bio = profile.bio || profile.description || '';
        const countBlock = profile._count as Record<string, unknown> | undefined;
        const followers = profile.followersCount ?? countBlock?.followers ?? '?';
        const following = profile.followingCount ?? countBlock?.following ?? '?';

        const lines = [
          `Profile: @${handle}`,
          `Name: ${displayName}`,
          `User ID: ${userId}`,
          `Followers: ${followers} | Following: ${following}`,
        ];
        if (bio) lines.push(`Bio: ${bio}`);

        return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    },
  );

  server.tool(
    'update-profile',
    "Change how YOUR profile looks on Mention only: display name, bio, avatar and links (requires authorization). It does not change your Oxy account or your other apps. For each field, a value sets Mention's own; null returns that field to your Oxy account's value; leave a field out to keep it. Acts for the account this connection is currently using (check with whoami). Undo by setting the fields to null.",
    {
      displayName: z
        .string()
        .nullable()
        .optional()
        .describe("Mention's display name, or null to use your Oxy account's"),
      bio: z
        .string()
        .nullable()
        .optional()
        .describe("Mention's bio (at most 500 characters), or null to use your Oxy account's"),
      avatar: z
        .string()
        .nullable()
        .optional()
        .describe(
          "The Oxy file id of one of YOUR OWN image files to use as Mention's avatar, or null to use your Oxy account's",
        ),
      links: z
        .array(z.object({ url: z.string().url(), title: z.string().optional() }))
        .nullable()
        .optional()
        .describe(
          "Mention's profile links (at most 10, replacing the current list), or null to use your Oxy account's",
        ),
    },
    withAuthGuard(async ({ displayName, bio, avatar, links }) => {
      const patch = {
        displayName: fieldPatch(displayName),
        avatar: fieldPatch(avatar),
        bio: fieldPatch(bio),
        links: fieldPatch(links?.map((link) => ({ url: link.url, title: link.title ?? '' }))),
      };
      const edit = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(edit).length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'Nothing to change: name at least one of displayName, bio, avatar or links.',
            },
          ],
          isError: true,
        };
      }
      try {
        const result = await api.patch('/profile/app-profile', edit);
        return {
          content: [{ type: 'text' as const, text: describeAppProfile(unwrapData(result)) }],
        };
      } catch (error) {
        return { content: [{ type: 'text' as const, text: formatApiError(error) }], isError: true };
      }
    }),
  );
}
