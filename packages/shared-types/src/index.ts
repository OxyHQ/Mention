/**
 * Shared Types for Mention
 *
 * This package contains TypeScript interfaces and types that are shared
 * between the frontend and backend applications to ensure type consistency.
 */

// Common types and enums
export * from './common';

// Profile types
export * from './profile';

// Post types
export * from './post';

// Canonical mention placeholder parsing and reconciliation
export * from './mentions';

// Interaction types
export * from './interaction';

// Media types
export * from './media';

// Where a video opens (Clips or Watch) and whether it is GIF-like
export * from './videoKind';

// Notification types
export * from './notification';

// List types
export * from './list';

// Lanes (a publisher's own named carriageways through their output)
export * from './lane';

// Channels (an Oxy account people follow without following the people who write for it)
export * from './channel';
export * from './community';

// Activity subscriptions ("notify me when this account posts")
export * from './subscription';

// Feed types
export * from './feed';

// Topic context notices (config-driven context card above results)
export * from './topicContext';
export * from './faircoin';

// The cashtag registry: the symbols a `$TAG` names and every spelling of each
export * from './cashtags';

// Language tags for multilingual post content (BCP-47 content tags, base-subtag matching)
export * from './language';

// External media embed preferences
export * from './externalEmbeds';

// Custom feeds (user-created timelines)
export * from './customFeed';

// Federation types (ActivityPub/Mastodon)
export * from './federation';

// Handle prefix stripping and comparison keys
export * from './handle';

// Trending-topic telemetry
export * from './trending';

// Public (unauthenticated) realtime namespace contract
export * from './realtime';

// Local moderation-integration state (CrowdSource reports, decisions, enforcement)
export * from './moderation';

// The standalone /polls/* attachment resource's wire contract
export * from './poll';

// Canonical MCP tool policy metadata shared by the transport and API guard.
export * from './mcpCapabilities';

// MTN Protocol types
export * from './mtn';

// Mention-owned job listings — the Clarity Jobs integration boundary (#952)
export * from './job';

// Community notes — rendered by Mention, owned by CrowdSource
export * from './communityNotes';

// The one-request search fan-out contract (`GET /search/overview`)
export * from './search';

export * from './deck';

export * from './membership';
export type { SerializedMute, MutedUsersResponse } from './mute';
export * from './applePodcast';

// Anonymous daily traffic counters (profile visits, post link clicks; #2371)
export * from './trafficInsights';

// Stories: 24-hour pictures, videos and texts (`/stories`)
export * from './story';

// Watch history and playlists, "Watch later" among them (`/watch/history`, `/playlists`)
export * from './watch';
// Mention Watch's film catalog (`/watch/films`)
export * from './film';

// The site's own structured data: its official profiles and schema.org types
export * from './seo';
