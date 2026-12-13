import { and, desc, eq } from 'drizzle-orm';
import { config } from '../../../config';
import {
  deleteRecordMapping,
  findPostRecordRef,
  findRecord,
  isOwnAccountDid,
  saveRecord,
} from '../../../db/atproto/accountRepository';
import { getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import { loadProfileBanner } from '../../activitypub/actorObject';
import { PdsError, pdsClient, type StrongRef } from '../pds/pdsClient';
import { withAccessToken } from '../pds/sessions';
import { uploadOxyImage } from './blobs';
import { profileAddress, profileDescription } from './linkBack';
import { buildPostWrite } from './postWrite';
import {
  buildFollowRecord,
  buildProfileRecord,
  buildSubjectRecord,
  FOLLOW_COLLECTION,
  LIKE_COLLECTION,
  POST_COLLECTION,
  PROFILE_COLLECTION,
  PROFILE_RKEY,
  REPOST_COLLECTION,
} from './records';
import { resolvePostRefs } from './refs';
import { postRecordKey } from './tid';

/**
 * One write into an account's repository, as it waits in the account's queue
 * (`repoQueue.ts`), and how it is applied.
 *
 * Every write is idempotent on `atproto_records` (account, collection,
 * subject): applying one twice — a retry, a duplicate event, a job that died
 * after the PDS took the write — leaves the repository as applying it once
 * does. A post's record key is derived from the post, and a like's, repost's or
 * follow's is fixed when the write is queued, so even a write the PDS took
 * before its mapping row was saved lands on the same record again.
 */
export type RepoOp =
  | { op: 'profile' }
  | { op: 'post.put'; postId: string }
  | { op: 'post.delete'; postId: string }
  | { op: 'repost.put'; postId: string; rkey: string; createdAt: string }
  | { op: 'repost.delete'; postId: string }
  | { op: 'like.put'; postId: string; rkey: string; createdAt: string }
  | { op: 'like.delete'; postId: string }
  | { op: 'follow.put'; did: string; rkey: string; createdAt: string }
  | { op: 'follow.delete'; did: string };

/** The repository a write goes into. */
export interface RepoAccount {
  oxyUserId: string;
  did: string;
}

/** What applying a write did. */
export type RepoOpResult = 'written' | 'deleted' | 'skipped';

function uriKey(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1);
}

/**
 * `putRecord` with `swapRecord` set to the version we last wrote. A swap that
 * fails means our mapping is behind the repository (a write the PDS took
 * before its row was saved); Mention is the repository's only writer, so the
 * record is put again without the swap.
 */
async function putRecord(
  token: string,
  input: {
    repo: string;
    collection: string;
    rkey: string;
    record: Record<string, unknown>;
    swapRecord?: string;
  },
): Promise<StrongRef> {
  try {
    const ref = await pdsClient.putRecord(token, input);
    return { uri: ref.uri, cid: ref.cid };
  } catch (error) {
    if (!(input.swapRecord && error instanceof PdsError && error.error === 'InvalidSwap')) {
      throw error;
    }
    const { swapRecord: _stale, ...unswapped } = input;
    const ref = await pdsClient.putRecord(token, unswapped);
    return { uri: ref.uri, cid: ref.cid };
  }
}

async function removeRecord(
  account: RepoAccount,
  collection: string,
  subject: string,
): Promise<RepoOpResult> {
  const existing = await findRecord(account.oxyUserId, collection, subject);
  if (!existing) return 'skipped';
  await withAccessToken(account.did, account.oxyUserId, (token) =>
    pdsClient.deleteRecord(token, { repo: account.did, collection, rkey: existing.rkey }),
  );
  await deleteRecordMapping(account.oxyUserId, collection, subject);
  return 'deleted';
}

async function writePost(account: RepoAccount, postId: string): Promise<RepoOpResult> {
  const existing = await findRecord(account.oxyUserId, POST_COLLECTION, postId);
  return withAccessToken(account.did, account.oxyUserId, async (token) => {
    const write = await buildPostWrite(account.oxyUserId, postId, token);
    if (write.kind === 'skip') return 'skipped';
    if (write.kind === 'remove') {
      if (!existing) return 'skipped';
      await pdsClient.deleteRecord(token, {
        repo: account.did,
        collection: POST_COLLECTION,
        rkey: existing.rkey,
      });
      await deleteRecordMapping(account.oxyUserId, POST_COLLECTION, postId);
      return 'deleted';
    }
    const rkey = existing?.rkey ?? postRecordKey(postId, write.createdAt);
    const ref = await putRecord(token, {
      repo: account.did,
      collection: POST_COLLECTION,
      rkey,
      record: write.record,
      ...(existing ? { swapRecord: existing.cid } : {}),
    });
    await saveRecord({
      oxyUserId: account.oxyUserId,
      collection: POST_COLLECTION,
      subject: postId,
      rkey: uriKey(ref.uri) || rkey,
      uri: ref.uri,
      cid: ref.cid,
    });
    return 'written';
  });
}

/** A like or a repost of a post that has a record (ours, or a Bluesky post). */
async function writeSubjectRecord(
  account: RepoAccount,
  collection: typeof LIKE_COLLECTION | typeof REPOST_COLLECTION,
  op: { postId: string; rkey: string; createdAt: string },
): Promise<RepoOpResult> {
  if (await findRecord(account.oxyUserId, collection, op.postId)) return 'skipped';
  const subject = (await resolvePostRefs(op.postId))?.ref;
  if (!subject) return 'skipped';
  const ref = await withAccessToken(account.did, account.oxyUserId, (token) =>
    putRecord(token, {
      repo: account.did,
      collection,
      rkey: op.rkey,
      record: buildSubjectRecord(collection, subject, new Date(op.createdAt)),
    }),
  );
  await saveRecord({
    oxyUserId: account.oxyUserId,
    collection,
    subject: op.postId,
    rkey: op.rkey,
    uri: ref.uri,
    cid: ref.cid,
  });
  return 'written';
}

/** A follow of a Bluesky account. Following one of Mention's own accounts is phase 2. */
async function writeFollow(
  account: RepoAccount,
  op: { did: string; rkey: string; createdAt: string },
): Promise<RepoOpResult> {
  if (await findRecord(account.oxyUserId, FOLLOW_COLLECTION, op.did)) return 'skipped';
  if (op.did === account.did || (await isOwnAccountDid(op.did))) return 'skipped';
  const ref = await withAccessToken(account.did, account.oxyUserId, (token) =>
    putRecord(token, {
      repo: account.did,
      collection: FOLLOW_COLLECTION,
      rkey: op.rkey,
      record: buildFollowRecord(op.did, new Date(op.createdAt)),
    }),
  );
  await saveRecord({
    oxyUserId: account.oxyUserId,
    collection: FOLLOW_COLLECTION,
    subject: op.did,
    rkey: op.rkey,
    uri: ref.uri,
    cid: ref.cid,
  });
  return 'written';
}

/** The user's newest pinned post that has a record of ours. */
async function pinnedPostRef(oxyUserId: string): Promise<StrongRef | undefined> {
  const [pinned] = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        eq(posts.oxyUserId, oxyUserId),
        eq(posts.metadataIsPinned, true),
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
      ),
    )
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(1);
  if (!pinned) return undefined;
  return (await findPostRecordRef(pinned.id, POST_COLLECTION)) ?? undefined;
}

/**
 * The profile record (`self`): the Oxy display name and bio, the avatar, the
 * banner Mention keeps, and the pinned post when it has a record.
 */
async function writeProfile(account: RepoAccount): Promise<RepoOpResult> {
  const user = await getServiceOxyClient().users.get(account.oxyUserId, { cache: false });
  if (!user?.username) return 'skipped';
  const [banner, pinnedPost] = await Promise.all([
    loadProfileBanner(account.oxyUserId),
    pinnedPostRef(account.oxyUserId),
  ]);
  const existing = await findRecord(account.oxyUserId, PROFILE_COLLECTION, PROFILE_RKEY);
  const ref = await withAccessToken(account.did, account.oxyUserId, async (token) => {
    const avatar = user.avatar ? await uploadOxyImage(token, user.avatar) : null;
    const bannerBlob = banner ? await uploadOxyImage(token, banner) : null;
    return putRecord(token, {
      repo: account.did,
      collection: PROFILE_COLLECTION,
      rkey: PROFILE_RKEY,
      record: buildProfileRecord({
        displayName: user.name?.displayName?.trim() || user.username,
        description: profileDescription(
          user.bio ?? '',
          profileAddress(config.web.origin, user.username),
        ),
        ...(avatar ? { avatar } : {}),
        ...(bannerBlob ? { banner: bannerBlob } : {}),
        ...(pinnedPost ? { pinnedPost } : {}),
        createdAt: existing?.createdAt ?? new Date(),
      }),
      ...(existing ? { swapRecord: existing.cid } : {}),
    });
  });
  await saveRecord({
    oxyUserId: account.oxyUserId,
    collection: PROFILE_COLLECTION,
    subject: PROFILE_RKEY,
    rkey: PROFILE_RKEY,
    uri: ref.uri,
    cid: ref.cid,
  });
  return 'written';
}

/** Apply one write to the account's repository. */
export async function applyRepoOp(account: RepoAccount, op: RepoOp): Promise<RepoOpResult> {
  switch (op.op) {
    case 'profile':
      return writeProfile(account);
    case 'post.put':
      return writePost(account, op.postId);
    case 'post.delete':
      return removeRecord(account, POST_COLLECTION, op.postId);
    case 'repost.put':
      return writeSubjectRecord(account, REPOST_COLLECTION, op);
    case 'repost.delete':
      return removeRecord(account, REPOST_COLLECTION, op.postId);
    case 'like.put':
      return writeSubjectRecord(account, LIKE_COLLECTION, op);
    case 'like.delete':
      return removeRecord(account, LIKE_COLLECTION, op.postId);
    case 'follow.put':
      return writeFollow(account, op);
    case 'follow.delete':
      return removeRecord(account, FOLLOW_COLLECTION, op.did);
    default: {
      const exhaustive: never = op;
      throw new Error(`Unknown repository write ${JSON.stringify(exhaustive)}`);
    }
  }
}

/** Whether a value read back from the queue is a write this module knows. */
export function isRepoOp(value: unknown): value is RepoOp {
  const op = value as Partial<Record<string, unknown>> | null;
  if (!op || typeof op.op !== 'string') return false;
  const has = (key: string) => typeof op[key] === 'string' && (op[key] as string).length > 0;
  switch (op.op) {
    case 'profile':
      return true;
    case 'post.put':
    case 'post.delete':
    case 'repost.delete':
    case 'like.delete':
      return has('postId');
    case 'repost.put':
    case 'like.put':
      return has('postId') && has('rkey') && has('createdAt');
    case 'follow.put':
      return has('did') && has('rkey') && has('createdAt');
    case 'follow.delete':
      return has('did');
    default:
      return false;
  }
}
