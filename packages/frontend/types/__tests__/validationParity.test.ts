import * as reference from '@/test-support/validationZodReference';
import * as current from '../validation';

jest.mock('@oxy.so/core/logger', () => ({
  ...jest.requireActual('@oxy.so/core/logger'),
  logger: { warn: jest.fn() },
}));

/**
 * The notification contract moved from zod to `lib/shapeCheck` (zod was ~460 KB
 * of the Android bundle). This holds the rewrite to the zod original
 * (`test-support/validationZodReference`): for a valid notification and every
 * single-field mutation of it — removed, null, undefined, each wrong type, an
 * unknown or a retired field added — both accept or both reject, and what they
 * return is the same, key for key.
 */

function notification(): Record<string, unknown> {
  const user = {
    id: 'user-1',
    username: 'alice',
    name: { displayName: 'Alice', extra: 'kept' },
    avatar: 'avatar-1',
    verified: true,
    isFederated: false,
    instance: 'mention.earth',
    federation: { domain: 'mention.earth', software: 'mention' },
    pronouns: 'she/her',
  };
  return {
    _id: 'notification-1',
    recipientId: 'viewer-1',
    actorId: 'user-1',
    type: 'like',
    entityId: 'post-1',
    entityType: 'post',
    read: false,
    createdAt: '2026-07-26T00:00:00.000Z',
    updatedAt: '2026-07-26T00:00:01.000Z',
    preview: 'Canonical',
    extraTopLevel: { kept: true },
    post: {
      id: 'post-1',
      user,
      authors: [
        { ...user, role: 'owner', status: 'accepted' },
        { id: 'user-2', name: {}, role: 'collaborator', status: 'pending' },
      ],
      content: { text: 'Canonical notification post', blocks: [] },
      attachments: { media: [] },
      documents: [{ id: 'doc-1', canonicalUrl: 'https://example.com/a', title: 'A' }],
      documentsPending: false,
      engagement: {
        replies: 0,
        reposts: 1,
        boosts: 1,
        likes: 2,
        downvotes: null,
        saves: 0,
        views: 10,
        impressions: 20,
      },
      viewerState: {
        isOwner: false,
        isCollaborator: false,
        isLiked: true,
        isDownvoted: false,
        isReposted: false,
        isSaved: true,
        collabInvitePending: false,
        viewerRole: 'owner',
      },
      permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
      metadata: {
        visibility: 'public',
        createdAt: '2026-07-26T00:00:00.000Z',
        updatedAt: '2026-07-26T00:00:00.000Z',
        language: 'en',
      },
      parentPostId: 'post-0',
      extraOnPost: 1,
    },
    actorId_populated: {
      kind: 'personal',
      character: { shape: 'circle' },
      color: null,
      _id: 'user-1',
      id: 'user-1',
      username: 'alice',
      name: { displayName: 'Alice', dropped: 'stripped by z.object' },
      avatar: 'avatar-1',
      droppedToo: true,
    },
    recipientId_populated: { kind: 'bot', username: 'channel' },
  };
}

type Path = (string | number)[];

function paths(value: unknown, prefix: Path = []): Path[] {
  if (value === null || typeof value !== 'object') return [];
  const out: Path[] = [];
  for (const key of Array.isArray(value) ? value.keys() : Object.keys(value)) {
    const child = (value as Record<string | number, unknown>)[key];
    out.push([...prefix, key], ...paths(child, [...prefix, key]));
  }
  return out;
}

function withChange(
  path: Path,
  change: (parent: Record<string | number, unknown>, key: string | number) => void,
) {
  const copy = notification();
  let parent = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, unknown>;
  change(parent, path[path.length - 1]);
  return copy;
}

const replacements: [string, unknown][] = [
  ['null', null],
  ['undefined', undefined],
  ['a number', 42],
  ['an infinite number', Number.POSITIVE_INFINITY],
  ['a string', 'text'],
  ['a boolean', true],
  ['an array', []],
  ['an object', {}],
  ['an unknown enum value', 'stranger'],
];

const cases: [string, unknown][] = [['the valid notification', notification()]];
for (const path of paths(notification())) {
  const where = path.join('.');
  cases.push([`${where} removed`, withChange(path, (parent, key) => delete parent[key])]);
  for (const [label, value] of replacements) {
    cases.push([
      `${where} as ${label}`,
      withChange(path, (parent, key) => {
        parent[key] = value;
      }),
    ]);
  }
}
for (const [where, field] of [
  ['post', 'isLiked'],
  ['post', 'isSaved'],
  ['post.user', 'handle'],
  ['post.user', 'avatarUrl'],
  ['post.authors.0', 'isVerified'],
  ['post.authors.1', 'handle'],
] as const) {
  cases.push([
    `${where} with the retired ${field}`,
    withChange(
      [...where.split('.').map((key) => (/^\d+$/.test(key) ? Number(key) : key)), field],
      (parent, key) => {
        parent[key] = 'x';
      },
    ),
  ]);
}
for (const value of [null, undefined, [], 'notification', 7, true]) {
  cases.push([`a ${JSON.stringify(value) ?? 'undefined'} notification`, value]);
}

describe('the shapeCheck contract matches the zod one', () => {
  it('starts from a notification both accept, and has enough cases to mean something', () => {
    const base = reference.ZRawNotification.safeParse(notification());
    if (!base.success) throw new Error(JSON.stringify(base.error.issues));
    expect(current.ZRawNotification.safeParse(notification()).success).toBe(true);
    expect(cases.length).toBeGreaterThan(500);
  });

  it.each(cases)('%s', (_label, input) => {
    const expected = reference.ZRawNotification.safeParse(input);
    const actual = current.ZRawNotification.safeParse(input);
    expect(actual.success).toBe(expected.success);
    if (expected.success && actual.success) expect(actual.data).toStrictEqual(expected.data);
  });

  it('validateNotifications keeps and drops the same notifications', () => {
    const inputs = cases.map(([, input]) => input);
    const expected = inputs.flatMap((input) => {
      const parsed = reference.ZRawNotification.safeParse(input);
      return parsed.success ? [parsed.data] : [];
    });
    expect(current.validateNotifications(inputs)).toStrictEqual(expected);
  });

  it('ZActor strips and keeps what zod did', () => {
    for (const input of [
      notification().actorId_populated,
      { username: 'agent', kind: 'bot', character: { recipe: 1 } },
      { kind: 'nobody' },
      { name: 'flat' },
      {},
      null,
    ]) {
      const expected = reference.ZActor.safeParse(input);
      const actual = current.ZActor.safeParse(input);
      expect(actual.success).toBe(expected.success);
      if (expected.success && actual.success) expect(actual.data).toStrictEqual(expected.data);
    }
  });
});
