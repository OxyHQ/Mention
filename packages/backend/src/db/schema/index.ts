/**
 * Drizzle Schema Barrel
 *
 * This file is the single entry point `drizzle.config.ts` generates migrations
 * from AND the object `db/postgres.ts` hands to `drizzle()` for the relational
 * query API — a table that is not re-exported here is invisible to both, so it
 * gets neither a migration nor a typed query.
 *
 * Only TABLE modules belong here. `deferredForeignKeys.ts` and
 * `protectedColumns.ts` are schema support, imported directly by the code that
 * needs them; the shared column builders come from `@oxy.so/db`.
 *
 * The conventions every table follows — naming, ids, enums, timestamps, foreign
 * keys, expiry, protected columns — are in `CONVENTIONS.md`. Read it before
 * adding a table.
 */
export * from './accountErasures';
export * from './membershipModeration';
export * from './adminScripts';
export * from './articles';
export * from './atproto';
export * from './blocklist';
export * from './channels';
export * from './channelMoves';
export * from './communities';
export * from './discovery';
export * from './engagement';
export * from './federation';
export * from './federationImports';
export * from './feeds';
export * from './followerHistory';
export * from './accountActivityDaily';
export * from './casualtySnapshots';
export * from './gates';
export * from './imports';
export * from './jobs';
export * from './lists';
export * from './mcp';
export * from './moderation';
export * from './moderationDirectives';
export * from './outbox';
export * from './oxyFiles';
export * from './postContent';
export * from './postEvaluations';
export * from './postSafety';
export * from './posts';
export * from './stories';
export * from './promotions';
export * from './quality';
export * from './instanceEthos';
export * from './events';
export * from './polls';
export * from './userProfile';
export * from './deck';

export * from './commerce';
export * from './memberships';

export * from './membershipBilling';
export * from './tips';

export * from './traffic';

export * from './watch';
export * from './films';

export * from './replyHighlights';
