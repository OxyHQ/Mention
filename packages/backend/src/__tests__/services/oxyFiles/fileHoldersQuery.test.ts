/**
 * Oxy's cache holders query (`files.holders_query`), against REAL rows: the
 * signed request at `POST /webhooks/oxy/files`, and which Mention records count
 * as holding a federation-media-cache file.
 *
 * Every id names a file this file created, so the shared database is safe.
 */

import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';
import { config } from '../../../config';
import { findHeldCacheFileIds } from '../../../db/federation/mediaCacheHolders';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { deletePostRecord, insertPostRecord } from '../../../db/posts/postRepository';
import { gifs } from '../../../db/schema/discovery';
import { federatedMediaCache } from '../../../db/schema/federation';
import { userSettings } from '../../../db/schema/userProfile';
import { createOxyFileEventsRoutes } from '../../../routes/oxyFileEvents.routes';
import {
  FILE_HOLDERS_QUERY_MAX_IDS,
  verifyFileHoldersQuery,
} from '../../../services/media/oxyFiles/fileHoldersQuery';

const AUTHOR = 'oxy-file-holders-author';
const SECRET = 'whsec_test_holders_0123456789';
const fid = (label: string) => `ofh-${label}-${randomUUID().slice(0, 8)}`;
const remote = (label: string) => `https://remote.example/ofh/${label}-${randomUUID()}.png`;

function queryBody(fileIds: string[], overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: randomUUID(),
    type: 'files.holders_query',
    occurredAt: new Date().toISOString(),
    namespace: '__federation_media_cache__',
    fileIds,
    ...overrides,
  });
}

function sign(body: string, secret = SECRET, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

function app() {
  const server = express();
  server.use('/webhooks', createOxyFileEventsRoutes());
  return server;
}

function ask(body: string, signature: string | null = sign(body)) {
  const call = request(app())
    .post('/webhooks/oxy/files')
    .set('Content-Type', 'application/json')
    .set('oxy-event-type', 'files.holders_query')
    .set('oxy-event-id', randomUUID());
  if (signature !== null) call.set('oxy-signature', signature);
  return call.send(body);
}

const mutableConfig = config.oxyFiles as { webhookSecret?: string; webhookPreviousSecret?: string };

/** One of each holder kind, plus ids nothing holds. */
const ids = {
  cached: fid('cached'),
  poster: fid('poster'),
  pending: fid('pending'),
  evicted: fid('evicted'),
  post: fid('post'),
  gif: fid('gif'),
  gifPreview: fid('gif-preview'),
  banner: fid('banner'),
  bannerDark: fid('banner-dark'),
  nobody: fid('nobody'),
  alsoNobody: fid('also-nobody'),
};
const cacheUrls: string[] = [];
let postId: string;
let gifId: string;
const bannerUser = fid('user');

beforeAll(async () => {
  await connectPostgres();
  const cacheRows = [
    {
      remoteUrl: remote('cached'),
      state: 'cached' as const,
      oxyFileId: ids.cached,
      posterFileId: ids.poster,
    },
    // A pending row can still carry the ids of an attempt in flight.
    { remoteUrl: remote('pending'), state: 'pending' as const, oxyFileId: ids.pending },
    // Eviction clears the ids; a row that kept one by any other path does not hold it.
    { remoteUrl: remote('evicted'), state: 'evicted' as const, oxyFileId: ids.evicted },
  ];
  cacheUrls.push(...cacheRows.map((row) => row.remoteUrl));
  await getDb().insert(federatedMediaCache).values(cacheRows);

  const record = await insertPostRecord({
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: PostType.IMAGE,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { media: [{ id: ids.post, type: 'image' }] },
  });
  postId = record.id;

  const [gif] = await getDb()
    .insert(gifs)
    .values({
      klipyId: fid('klipy'),
      width: 10,
      height: 10,
      mp4FileId: ids.gif,
      previewFileId: ids.gifPreview,
      storage: 'federation_cache',
    })
    .returning({ id: gifs.id });
  gifId = gif.id;

  await getDb().insert(userSettings).values({
    oxyUserId: bannerUser,
    profileHeaderImage: ids.banner,
    profileHeaderImageDark: ids.bannerDark,
  });
});

beforeEach(() => {
  mutableConfig.webhookSecret = SECRET;
  mutableConfig.webhookPreviousSecret = undefined;
});

afterAll(async () => {
  await getDb()
    .delete(federatedMediaCache)
    .where(inArray(federatedMediaCache.remoteUrl, cacheUrls));
  await deletePostRecord(postId);
  await getDb().delete(gifs).where(eq(gifs.id, gifId));
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, bannerUser));
  await closePostgres();
});

describe('POST /webhooks/oxy/files, files.holders_query', () => {
  it('answers the subset Mention holds, one of each holder kind, in the order asked', async () => {
    const asked = [
      ids.nobody,
      ids.cached,
      ids.poster,
      ids.pending,
      ids.evicted,
      ids.post,
      ids.gif,
      ids.gifPreview,
      ids.banner,
      ids.bannerDark,
      ids.alsoNobody,
    ];
    const response = await ask(queryBody(asked)).expect(200);
    expect(response.body).toEqual({
      held: [
        ids.cached,
        ids.poster,
        ids.pending,
        ids.post,
        ids.gif,
        ids.gifPreview,
        ids.banner,
        ids.bannerDark,
      ],
    });
  });

  it('answers an empty list when nothing is held', async () => {
    const response = await ask(queryBody([ids.nobody])).expect(200);
    expect(response.body).toEqual({ held: [] });
  });

  it('refuses a wrong signature with 401', async () => {
    const body = queryBody([ids.cached]);
    await ask(body, sign(body, 'whsec_someone_else_000000')).expect(401);
  });

  it('refuses a missing signature with 401', async () => {
    await ask(queryBody([ids.cached]), null).expect(401);
  });

  it('refuses a signature over a different body with 401', async () => {
    const body = queryBody([ids.cached]);
    await ask(queryBody([ids.nobody]), sign(body)).expect(401);
  });

  it('refuses a stale timestamp with 401, even when correctly signed', async () => {
    const body = queryBody([ids.cached]);
    const stale = Math.floor(Date.now() / 1000) - 301;
    await ask(body, sign(body, SECRET, stale)).expect(401);
  });

  it('accepts the previous secret during a rotation', async () => {
    mutableConfig.webhookSecret = 'whsec_new_secret_holders_0000';
    mutableConfig.webhookPreviousSecret = SECRET;
    const response = await ask(queryBody([ids.cached, ids.nobody])).expect(200);
    expect(response.body).toEqual({ held: [ids.cached] });
  });

  it('refuses more than 2,000 ids with 400', async () => {
    const tooMany = Array.from({ length: FILE_HOLDERS_QUERY_MAX_IDS + 1 }, (_, i) => `f${i}`);
    await ask(queryBody(tooMany)).expect(400);
  });

  it('refuses an empty id list with 400', async () => {
    await ask(queryBody([])).expect(400);
  });

  it('refuses another namespace with 400', async () => {
    await ask(queryBody([ids.banner], { namespace: '__someone_else__' })).expect(400);
  });

  it('refuses a body of another type with 400', async () => {
    await ask(queryBody([ids.cached], { type: 'file.deleted' })).expect(400);
  });

  it('refuses with 503 (Oxy keeps every file) until a secret is configured', async () => {
    mutableConfig.webhookSecret = undefined;
    await ask(queryBody([ids.cached])).expect(503);
  });

  it('never lets the challenge shortcut answer for the holders type', async () => {
    // A file event body of type `webhook.challenge` skips the signature; a
    // holders query never does.
    await ask(JSON.stringify({ type: 'webhook.challenge', challenge: 'abc' }), null).expect(401);
  });
});

describe('verifyFileHoldersQuery', () => {
  it('accepts any one of several v1 signatures, as core does', () => {
    const body = queryBody([ids.cached]);
    const t = Math.floor(Date.now() / 1000);
    const good = sign(body, SECRET, t).split('v1=')[1];
    const header = `t=${t},v1=${'0'.repeat(64)},v1=${good.toUpperCase()}`;
    expect(verifyFileHoldersQuery(body, { 'oxy-signature': header }, SECRET).fileIds).toEqual([
      ids.cached,
    ]);
  });

  it('dedupes the ids', () => {
    const body = queryBody([ids.cached, ids.cached]);
    expect(verifyFileHoldersQuery(body, { 'oxy-signature': sign(body) }, SECRET).fileIds).toEqual([
      ids.cached,
    ]);
  });

  it('refuses a header with no t= as malformed', () => {
    const body = queryBody([ids.cached]);
    const v1 = sign(body).split('v1=')[1];
    expect(() => verifyFileHoldersQuery(body, { 'oxy-signature': `v1=${v1}` }, SECRET)).toThrow(
      'Malformed oxy-signature header',
    );
  });
});

describe('findHeldCacheFileIds, as the eviction job asks it', () => {
  it("does not count the asking entries' own hold", async () => {
    const held = await findHeldCacheFileIds(getDb(), [ids.cached, ids.poster], {
      excludeRemoteUrls: [cacheUrls[0]],
    });
    expect([...held]).toEqual([]);
  });

  it('still counts every other holder of the same file', async () => {
    const sharedUrl = remote('shared');
    cacheUrls.push(sharedUrl);
    await getDb()
      .insert(federatedMediaCache)
      .values({ remoteUrl: sharedUrl, state: 'cached', oxyFileId: ids.cached });
    const held = await findHeldCacheFileIds(getDb(), [ids.cached, ids.poster], {
      excludeRemoteUrls: [cacheUrls[0]],
    });
    expect([...held]).toEqual([ids.cached]);
  });
});
