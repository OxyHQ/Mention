import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * The move to Allo (Allo ADR 0004 §8) against REAL rows: what the script reads as the
 * channel's timeline, and the mapping the apply and delete passes read. The passes
 * themselves are `moveChannelToAllo.test.ts`, over fakes.
 */

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { channelMoves } from '../../db/schema';
import { findChannelMoves, recordChannelMove } from '../../db/channels/channelMoveRepository';
import { listChannelPosts } from '../../scripts/moveChannelToAllo';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('move-channel-to-allo');
const CHANNEL = scope.user('channel');

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await getDb().delete(channelMoves).where(eq(channelMoves.alloChannelHandle, 'move_rows_test'));
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('moveChannelToAllo over real rows', () => {
  it('reads the channel’s own published timeline, oldest first, with its text and media', async () => {
    const newer = await seedPost(scope, {
      oxyUserId: CHANNEL,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
      content: {
        variants: [{ source: 'author', text: 'the newer post', tag: 'en' }],
        media: [{ id: 'move-file-1', type: 'image', alt: 'A chart', width: 800, height: 600 }],
      },
    });
    const older = await seedPost(scope, {
      oxyUserId: CHANNEL,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      content: { variants: [{ source: 'author', text: 'the older post', tag: 'en' }] },
    });
    await seedPost(scope, {
      oxyUserId: CHANNEL,
      parentPostId: newer.id,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    await seedPost(scope, {
      oxyUserId: CHANNEL,
      status: 'scheduled',
      scheduledFor: new Date('2027-01-01T00:00:00.000Z'),
    });
    await seedPost(scope, { oxyUserId: scope.user('someone-else') });

    const timeline = await listChannelPosts(CHANNEL);
    expect(timeline.map((post) => post.id)).toEqual([older.id, newer.id]);
    expect(timeline[0]).toMatchObject({
      text: 'the older post',
      media: [],
      visibility: 'public',
      sensitive: false,
      attachments: [],
      hasLocation: false,
    });
    expect(timeline[1]).toMatchObject({
      text: 'the newer post',
      media: [expect.objectContaining({ mediaId: 'move-file-1', type: 'image', alt: 'A chart' })],
    });
  });

  it('keeps the first mapping of a post and finds mappings by post id', async () => {
    await recordChannelMove({
      mentionPostId: 'move-rows-1',
      alloChannelHandle: 'move_rows_test',
      alloPostId: 'a1',
    });
    await recordChannelMove({
      mentionPostId: 'move-rows-1',
      alloChannelHandle: 'move_rows_test',
      alloPostId: 'other',
    });
    const found = await findChannelMoves(['move-rows-1', 'move-rows-absent']);
    expect([...found.keys()]).toEqual(['move-rows-1']);
    expect(found.get('move-rows-1')).toMatchObject({
      alloChannelHandle: 'move_rows_test',
      alloPostId: 'a1',
    });
  });
});
