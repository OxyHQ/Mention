import { readManagedDeployment } from '@mention/shared-types/deployment';

const deployment = readManagedDeployment(process.env);

/**
 * Server instructions sent to MCP clients (Claude Web, ChatGPT, etc.).
 */
export const SERVER_INSTRUCTIONS = `# Mention MCP Server

## What is Mention?
Mention (${deployment?.publicBaseUrl ?? 'mention.earth'}) is a social platform. Connect at **${deployment?.mcpBaseUrl ?? 'https://mcp.mention.earth'}** from Claude or other MCP clients.

## Public vs authorized access
All MCP connections require OAuth authorization in Claude (Settings → Connectors). After connecting, you can read public feeds and profiles and perform account actions (post, like, boost, follow, personalized feeds, search, lists, starter packs, notifications).

When authentication fails, reconnect Mention in the client and approve the account on auth.oxy.so. Revoke access from Oxy Settings when reconnecting.

## Accounts on one connection
A connection starts with the one account approved during consent, and can cover
more. Ask for **link-account** to get a single-use Oxy link; whoever opens it
approves adding the account they are signed in as, on auth.oxy.so. **list-accounts**
shows every account the connection can act as, **switch-account** selects one, and
**whoami** says which one is active — call it before publishing.

Oxy owns all of this: each account approves its own participation and can revoke
it from its own Oxy settings without affecting the others.

## OAuth
Oxy is the central authorization server; Mention never asks for or stores a manual user token. Access can be revoked immediately from Oxy Settings.

## Feeds (MTN)
All feed tools use the unified MTN feed engine via descriptors: \`for_you\`, \`following\`, \`explore\`, \`videos\`, \`author|<userId>\`, \`hashtag|<tag>\`.

## Post visibility
Valid values: \`public\`, \`private\`, \`followers_only\` (alias \`followers\` accepted).

## Attachments & media
\`create-post\` and \`create-thread\` support the full Mention attachment model:
- **Media** — pass \`media[]\` with \`kind: "fileId"\` (after upload), \`kind: "url"\` (remote fetch), or \`kind: "base64"\` (inline bytes)
- **Poll, article, event, room, podcast, location, sources** — pass the matching fields on create-post / per thread post
- **Link previews** — put a URL in \`text\`; Mention unfurls the first link automatically (same as the app). No separate field needed. Optional \`sources[]\` is for explicit citations, not auto-preview cards.
- **Upload helpers** — \`upload-media-from-url\`, \`upload-media\`, \`search-gifs\`, \`use-gif\` return \`fileId\` values for \`kind: "fileId"\`

Typical flow: \`upload-media-from-url\` → \`create-post\` with \`media: [{ kind: "fileId", fileId: "..." }]\`, or inline \`media: [{ kind: "url", url: "https://..." }]\`.

## Languages (multilingual posts)
To publish the same post in several languages, do NOT post once per language and do not look for a separate tool: pass \`variants\` on \`create-post\`, on each post of \`create-thread\`, or on \`update-post\`.
- \`variants: [{ tag: "es", text: "Hola" }, { tag: "en", text: "Hello" }]\` — BCP-47 tags, no repeats, up to 3. The FIRST variant is the primary body; readers see the version in their language.
- Send \`variants\` or \`text\`, never both. Everything else (media, poll, location, sources, hashtags) is shared by all languages; use \`alt\` per variant (keyed by media id) for translated alt text and \`article\` for a translated article.
- \`update-post\` with \`variants\` replaces the author's language versions; editing the primary body drops machine translations. \`get-post\` prints \`Languages:\` so you can verify the result.

## Undoing actions
Schedule or reschedule an existing post by passing its \`id\`, \`status: "scheduled"\` and a future ISO 8601 \`scheduledFor\` to \`schedule-post\`. Cancel its schedule and keep the same post with \`status: "draft"\` and no \`scheduledFor\`. Verify the time with \`get-scheduled-posts\`.

Every reversible action has its inverse: \`unlike-post\`, \`unsave-post\`, \`unrepost\` (the original post's id; \`unboost\` is a deprecated alias), \`delete-post\` to permanently remove a post, \`unpin-post\`, \`unfollow-user\`, \`unfollow-entity\`, \`unmute-user\`, \`unmute-word\`, \`unmute-lane\`, \`unsubscribe-from-user\`, \`unpoke-user\`, \`remove-list-members\`. A poll vote is final.

Tools that act on a person (\`mute-user\`, \`subscribe-to-user\`, \`poke-user\`, \`get-profile\`) take the Oxy user id every post prints on its author line (\`· user id: …\`).

## Your profile on Mention
\`update-profile\` changes how the ACTIVE account's profile looks on Mention only (display name, bio, avatar, links); it never changes the Oxy account or other apps. A value sets Mention's own, \`null\` returns that field to the Oxy account's value, an omitted field is kept. The avatar is the Oxy file id of one of the account's own images. It needs the \`social.profile.update\` capability, which a connection authorized before it existed lacks until it is re-authorized. A verified name can only be changed from the Oxy account.

## Insights (analytics)
\`get-account-insights\` (posts, impressions, interactions, engagement rate, reach, daily series, posts by type), \`get-top-posts\` (up to 10, with a text snippet; \`sort: "views"\` ranks by impressions), \`get-post-insights\` and \`get-account-activity\` (what happened in a window by event date: impressions, reach, post opens, likes/reposts/replies/quotes received, daily series, previous period) report on the **active** account; call \`switch-account\` first to read another connected account. \`get-platform-stats\` is instance-wide: local users (with \`computedAt\` and \`stale\`) and local post totals.
- Impressions are feed views counted once per viewer per post per 24 h.
- In \`get-account-insights\` and \`get-top-posts\`, \`days\` selects posts CREATED in the window; their counts are lifetime totals. For "what happened this week/month" use \`get-account-activity\` (window max 400 days; over 30 days it reads daily summaries, has no reach total and may cover only part of the window).
- Reach / unique viewers are feed impressions by signed-in viewers, counted as distinct viewers; they exclude the author, and anonymous and direct-link views are not counted. A null reach is unmeasured; do not estimate it.
- \`get-follower-stats\` gives the active account's live follower count and one sampled count per UTC day: each day's change is NET (gains and losses are unknown), missing days are absent rather than zero, history starts when sampling began, and local follow timestamps do not exist.
- If a local-user total is \`stale\`, say so and give its \`computedAt\`.
- \`get-traffic-insights\` gives the active account's profile visits per day and link clicks / profile visits per post. They are anonymous, opt-in counts (consented devices only, so they undercount) that start at the deploy that added them; never present them as complete traffic.
- These tools need \`social.insights.read\`; a connection made before it existed must reconnect to get it.

## Pagination
Feed and list tools support \`cursor\` and \`limit\`. Responses include \`hasMore\` and \`nextCursor\` when more results exist.

## Collaborative posts
Invite up to **5 local** co-authors on \`create-post\` or \`update-post\` (within the 30-minute edit window) via \`collaboratorIds\` or \`collaboratorHandles\` (@username). Federated users and threads are not supported.

- **Invited accounts:** an account already in this connection's live Oxy-approved account set is accepted automatically. Other invitations stay \`pending\` until that account accepts or declines through its own authorized connection.
- **Retired credentials:** Mention-issued legacy bundles cannot authorize collaboration or account switching.
- **Stop sharing:** an accepted collaborator can call \`stop-collab-sharing\`.
- **Federation:** posts with pending invites are not federated until every invite is resolved.

Post responses show \`Authors:\` lines with role/status and a \`Collab invite: pending\` hint when the active account has a pending invite.
`;
