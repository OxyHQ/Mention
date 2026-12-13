/**
 * Mention's own accounts on Bluesky (docs/bluesky-native.md): one repository per
 * enrolled user on Mention's PDS, and the records Mention wrote into it.
 *
 * Both tables are empty until a user is enrolled, and every outbound and inbound
 * path acts only for a row here, so the code that reads them is inert until then.
 */

import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, inList, updatedAt } from '@oxy.so/db';

/**
 * Where an account is in its life:
 *
 * - `provisioning`: enrolled, handle claimed, the PDS account not finished yet
 *   (it may already have a DID: creation resumes from where it stopped);
 * - `active`: the repository exists and Mention writes into it;
 * - `deactivated`: hidden on Bluesky, repository kept;
 * - `deleted`: repository deleted (the toggle went off). The DID is kept, so a
 *   later enrollment brings the account back on the same identity.
 */
export const ATPROTO_ACCOUNT_STATUSES = [
  'provisioning',
  'active',
  'deactivated',
  'deleted',
] as const;

/**
 * `atproto_accounts` — one row per enrolled Mention user.
 *
 * `handle` is the full handle (`<label>.mention.earth`). It is unique among the
 * accounts that are not deleted, which is what settles two usernames reaching the
 * same label: the first claim wins and the next takes `<label>-2`. A deleted
 * account frees its handle.
 *
 * `username` is the Oxy username the handle was derived from, kept so the handle
 * host can redirect to `mention.org/@<username>` without asking Oxy.
 */
export const atprotoAccounts = pgTable(
  'atproto_accounts',
  {
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().primaryKey(),
    /** The account's `did:plc`, null until the PDS created it. */
    did: text(),
    handle: text().notNull(),
    username: text().notNull(),
    status: text({ enum: ATPROTO_ACCOUNT_STATUSES }).notNull().default('provisioning'),
    /** The last failure of a lifecycle step, for the operator; null once it succeeds. */
    lastError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'atproto_accounts_status_check',
      sql`${t.status} in (${sql.raw(inList(ATPROTO_ACCOUNT_STATUSES))})`,
    ),
    uniqueIndex('atproto_accounts_did_key').on(t.did),
    uniqueIndex('atproto_accounts_live_handle_key')
      .on(t.handle)
      .where(sql`${t.status} <> 'deleted'`),
  ],
);

/**
 * `atproto_records` — a record Mention wrote into an account's repository, keyed
 * by what it stands for.
 *
 * `subject` is the local thing the record mirrors: the post id for a post, the
 * liked or reposted post's id for a like or a repost, the followed DID for a
 * follow, `self` for the profile. One record per (account, collection, subject)
 * is what makes every write idempotent. `uri` is unique so an inbound reply,
 * like or quote naming one of our records finds the local post it stands for.
 */
export const atprotoRecords = pgTable(
  'atproto_records',
  {
    oxyUserId: text()
      .notNull()
      .references(() => atprotoAccounts.oxyUserId, { onDelete: 'cascade' }),
    /** The record's NSID (`app.bsky.feed.post`, `app.bsky.feed.like`, …). */
    collection: text().notNull(),
    subject: text().notNull(),
    rkey: text().notNull(),
    /** `at://<did>/<collection>/<rkey>`. */
    uri: text().notNull(),
    /** The CID of the version last written, for strong references and `swapRecord`. */
    cid: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.oxyUserId, t.collection, t.subject] }),
    uniqueIndex('atproto_records_uri_key').on(t.uri),
    index('atproto_records_collection_subject_idx').on(t.collection, t.subject),
  ],
);
