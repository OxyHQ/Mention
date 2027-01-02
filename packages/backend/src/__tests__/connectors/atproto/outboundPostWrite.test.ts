import type { MediaItem } from '@mention/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostRecord } from '../../../db/posts/postRecord';
import { OWN_POST_HOSTS } from '../../../utils/ownPostLinks';

const stored = new Map<string, PostRecord>();
vi.mock('../../../db/posts/postRepository', () => ({
  loadPostRecord: vi.fn(async (id: string) => stored.get(id) ?? null),
}));

const federatable = vi.fn((records: readonly PostRecord[]) => [...records]);
vi.mock('../../../services/federation/publicationPolicy', () => ({
  filterFederatablePosts: async (records: readonly PostRecord[]) => federatable(records),
}));

const documents = new Map<string, { title?: string; description?: string; imageUrl?: string }>();
vi.mock('../../../utils/clarityDocuments', () => ({
  postPreviewableUrls: (_content: unknown, text: string) => text.match(/https:\/\/\S+/g) ?? [],
  resolveClarityDocuments: async (urls: string[]) => ({
    documents: new Map(
      urls.flatMap((url) => (documents.has(url) ? [[url, documents.get(url)]] : [])),
    ),
    pending: new Set(),
  }),
}));

const blob = (id: string) => ({
  $type: 'blob',
  ref: { $link: id },
  mimeType: 'image/webp',
  size: 9,
});
vi.mock('../../../connectors/atproto/outbound/blobs', () => ({
  uploadOxyImage: vi.fn(async (_token: string, ref: string) =>
    ref === 'broken' ? null : blob(ref),
  ),
  uploadImageUrl: vi.fn(async (_token: string, url: string) => blob(url)),
}));

vi.mock('../../../connectors/atproto/outbound/mentions', () => ({
  resolveMentionTargets: async (ids: string[]) =>
    new Map(ids.map((id) => [id, { label: `${id}.bsky.social`, did: `did:plc:${id}` }])),
}));

const REF = (name: string) => ({
  uri: `at://did:plc:x/app.bsky.feed.post/${name}`,
  cid: `cid-${name}`,
});
const withRecord = new Set<string>();
vi.mock('../../../connectors/atproto/outbound/refs', () => ({
  resolvePostRefs: async (id: string) =>
    withRecord.has(id) ? { ref: REF(id), root: REF('root') } : null,
  resolveReplyRefs: async (id: string) =>
    withRecord.has(id) ? { root: REF('root'), parent: REF(id) } : null,
}));

const { buildPostWrite } = await import('../../../connectors/atproto/outbound/postWrite');
const { postPageUrl } = await import('../../../connectors/atproto/outbound/linkBack');

const USER = 'user-1';
const CREATED = new Date('2026-12-01T10:00:00.000Z');

function post(
  overrides: Partial<PostRecord> = {},
  text = 'hello',
  media: MediaItem[] = [],
): PostRecord {
  const record = {
    id: 'p1',
    oxyUserId: USER,
    authorship: [],
    type: 'text',
    visibility: 'public',
    status: 'published',
    isReply: false,
    hasLinks: false,
    isEdited: false,
    translatedLanguages: [],
    hashtags: [],
    editHistory: [],
    replyPermission: [],
    reviewReplies: false,
    quotesDisabled: false,
    correctionCount: 0,
    lastCorrectedAt: null,
    boostOf: null,
    quoteOf: null,
    parentPostId: null,
    threadId: null,
    scheduledFor: null,
    writtenByOxyUserId: null,
    laneId: null,
    communityOxyUserId: null,
    content: { variants: [{ tag: 'es', text, source: 'author' }], media },
    mentions: [],
    recipients: [],
    metadata: {},
    createdAt: CREATED,
    updatedAt: CREATED,
    ...overrides,
  } as unknown as PostRecord;
  stored.set(record.id, record);
  return record;
}

const image = (id: string): MediaItem => ({
  id,
  type: 'image',
  alt: `alt ${id}`,
  width: 4,
  height: 3,
});

beforeEach(() => {
  stored.clear();
  withRecord.clear();
  documents.clear();
  federatable.mockImplementation((records) => [...records]);
});

describe('buildPostWrite', () => {
  it('publishes a post that fits as written, with its language and its own time', async () => {
    post({ mentions: ['alice'] }, 'hola [mention:alice] #tag');
    const write = await buildPostWrite(USER, 'p1', 'token');
    expect(write).toEqual({
      kind: 'record',
      createdAt: CREATED,
      record: expect.objectContaining({
        $type: 'app.bsky.feed.post',
        text: 'hola @alice.bsky.social #tag',
        langs: ['es'],
        createdAt: '2026-12-01T10:00:00.000Z',
      }),
    });
    const record = (write as { record: { facets: unknown[] } }).record;
    expect(record.facets).toHaveLength(2);
    expect(record).not.toHaveProperty('embed');
    expect(record).not.toHaveProperty('labels');
  });

  it('cuts a long post, links back, and carries its images and its sensitive label', async () => {
    post({ metadata: { isSensitive: true } }, `${'palabra '.repeat(60)}fin`, [
      image('a'),
      image('b'),
    ]);
    const write = await buildPostWrite(USER, 'p1', 'token');
    const record = (write as { record: Record<string, unknown> }).record;
    const text = record.text as string;
    expect(text.endsWith(`…\n\n${postPageUrl('p1').replace(/^https?:\/\//, '')}`)).toBe(true);
    expect(record.embed).toMatchObject({
      $type: 'app.bsky.embed.images',
      images: [
        { image: blob('a'), alt: 'alt a', aspectRatio: { width: 4, height: 3 } },
        { image: blob('b'), alt: 'alt b' },
      ],
    });
    expect(record.labels).toEqual({
      $type: 'com.atproto.label.defs#selfLabels',
      values: [{ val: 'graphic-media' }],
    });
  });

  it('links back a short post whose video or extra images the record cannot carry', async () => {
    post({}, 'clip', [{ id: 'v', type: 'video' }]);
    let record = ((await buildPostWrite(USER, 'p1', 'token')) as { record: { text: string } })
      .record;
    expect(record.text).toMatch(/^clip\n\n.+\/p\/p1$/);

    post({}, 'five', ['a', 'b', 'c', 'd', 'e'].map(image));
    record = ((await buildPostWrite(USER, 'p1', 'token')) as { record: { text: string } }).record;
    expect(record.text).toMatch(/^five\n\n/);

    post({}, 'one broke', [image('broken')]);
    record = ((await buildPostWrite(USER, 'p1', 'token')) as { record: { text: string } }).record;
    expect(record.text).toMatch(/^one broke\n\n/);
  });

  it('gives a post without images its link card, thumbnail as a blob', async () => {
    documents.set('https://example.com/a', {
      title: 'A page',
      description: 'About it',
      imageUrl: 'https://clarity.example/images/1',
    });
    post({}, 'read https://example.com/a');
    const record = (
      (await buildPostWrite(USER, 'p1', 'token')) as { record: Record<string, unknown> }
    ).record;
    expect(record.embed).toEqual({
      $type: 'app.bsky.embed.external',
      external: {
        uri: 'https://example.com/a',
        title: 'A page',
        description: 'About it',
        thumb: blob('https://clarity.example/images/1?variant=w640'),
      },
    });
  });

  it('writes a reply only when its parent has a record, with root and parent', async () => {
    post({ isReply: true, parentPostId: 'parent' });
    expect(await buildPostWrite(USER, 'p1', 'token')).toEqual({
      kind: 'skip',
      reason: 'parent-has-no-record',
    });
    withRecord.add('parent');
    const record = (
      (await buildPostWrite(USER, 'p1', 'token')) as { record: Record<string, unknown> }
    ).record;
    expect(record.reply).toEqual({ root: REF('root'), parent: REF('parent') });
  });

  it('still writes a quote made from a link when the quoted post has no record: the link says it', async () => {
    const text = `look https://${OWN_POST_HOSTS[0]}/p/quoted`;
    post({ quoteOf: 'quoted' }, text);
    expect(await buildPostWrite(USER, 'p1', 'token')).toMatchObject({
      kind: 'record',
      record: { text },
    });
  });

  it('writes a quote only when the quoted post has a record, beside its images', async () => {
    post({ quoteOf: 'quoted' }, 'look', [image('a')]);
    expect((await buildPostWrite(USER, 'p1', 'token')).kind).toBe('skip');
    withRecord.add('quoted');
    const record = (
      (await buildPostWrite(USER, 'p1', 'token')) as { record: Record<string, unknown> }
    ).record;
    expect(record.embed).toMatchObject({
      $type: 'app.bsky.embed.recordWithMedia',
      record: { $type: 'app.bsky.embed.record', record: REF('quoted') },
      media: { $type: 'app.bsky.embed.images' },
    });
  });

  it('removes the record of a post that is gone or no longer passes the publication filters', async () => {
    expect(await buildPostWrite(USER, 'missing', 'token')).toEqual({ kind: 'remove' });
    post();
    federatable.mockImplementation(() => []);
    expect(await buildPostWrite(USER, 'p1', 'token')).toEqual({ kind: 'remove' });
  });

  it('never writes someone else’s post, an imported one, or a boost as a post', async () => {
    post({ oxyUserId: 'other' });
    expect((await buildPostWrite(USER, 'p1', 'token')).kind).toBe('skip');
    post({ boostOf: 'x' });
    expect((await buildPostWrite(USER, 'p1', 'token')).kind).toBe('skip');
    post({ federation: { activityId: 'at://did:plc:x/app.bsky.feed.post/1' } });
    expect((await buildPostWrite(USER, 'p1', 'token')).kind).toBe('skip');
  });
});
