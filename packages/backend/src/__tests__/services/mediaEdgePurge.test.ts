/**
 * The federated-media edge purge: which tags it names, how it batches and paces
 * them per zone, what it counts, and that no failure of it reaches the action.
 *
 * The queue and the HTTP call are the seams. That the proxy's responses carry
 * the same tags is `routes/mediaProxyEdgeTags.test.ts`; that the domain purge
 * queues them is `scripts/purgeBlockedDomainContent.test.ts`.
 */
import type { Job } from 'bullmq';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  incrementCounter: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  token: 'test-purge-token' as string | undefined,
}));

vi.mock('../../queue/producers', () => ({ enqueuePostPageEdgePurge: mocks.enqueue }));

/** The queue's Redis, as the Free-plan budget uses it: one counter per minute. */
const redis = vi.hoisted(() => {
  const counters = new Map<string, number>();
  return {
    counters,
    fail: false,
    incrby: vi.fn(async (key: string, by: number) => {
      if (redis.fail) throw new Error('redis down');
      const next = (counters.get(key) ?? 0) + by;
      counters.set(key, next);
      return next;
    }),
    decrby: vi.fn(async (key: string, by: number) => {
      const next = (counters.get(key) ?? 0) - by;
      counters.set(key, next);
      return next;
    }),
    pexpire: vi.fn(async () => 1),
  };
});
vi.mock('../../queue/connection', () => ({ getQueueConnection: () => redis }));
vi.mock('../../utils/metrics', () => ({ metrics: { incrementCounter: mocks.incrementCounter } }));
vi.mock('../../utils/logger', () => ({
  logger: { error: mocks.error, warn: mocks.warn, info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    config: {
      ...actual.config,
      edgePurge: { ...actual.config.edgePurge, enabled: true },
    },
    getCloudflarePurgeToken: () => mocks.token,
  };
});

import { config } from '../../config';
import {
  MEDIA_EDGE_PURGED_METRIC,
  mediaEdgePurgeZoneIds,
  planMediaEdgePurge,
  purgeMediaEdge,
  resetRefusedMediaEdgePurgeMemory,
  runMediaEdgePurge,
  scheduleRefusedMediaEdgePurge,
} from '../../services/media/mediaEdgePurge';
import {
  mediaHostTag,
  mediaPurgeTags,
  mediaResponseTags,
  mediaUrlTag,
  normalizeMediaUrl,
} from '../../services/media/mediaEdgeTags';
import { processPostPageEdgePurgeJob } from '../../services/webshell/postPageEdgePurgeJob';
import {
  POST_PAGE_PURGE_FAILED_METRIC,
  POST_PAGE_PURGE_GAVE_UP_LOG,
} from '../../services/webshell/postPageEdgePurge';
import { CLOUDFLARE_PURGE_MAX_TAGS } from '../../services/webshell/cloudflarePurgeClient';
import {
  MEDIA_EDGE_PURGE_BURST,
  MEDIA_EDGE_PURGE_SPACING_MS,
  POST_PAGE_EDGE_PURGE_DELAY_MS,
  POST_PAGE_EDGE_PURGE_PRIORITY_ACTION,
  POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP,
} from '../../queue/constants';
import { QueueFullError } from '../../queue/queueFullError';
import {
  FREE_PLAN_PURGES_PER_MINUTE,
  isFreePlanZone,
  reserveFreePlanPurges,
} from '../../services/webshell/freePlanPurgeBudget';
import type { PostPageEdgePurgeJobData } from '../../queue/types';

const EARTH_ZONE = '6c2a616f72102ee543329c87fa3b5e08';
const ORG_ZONE = 'ddc06f6e288850f424a6c06d24fbd605';

const fetchMock = vi.fn();

function cloudflareAlwaysSucceeds(): void {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ success: true, errors: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

function cloudflareAnswers(status: number, body: unknown): void {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

function setEnabled(enabled: boolean): void {
  (config.edgePurge as { enabled: boolean }).enabled = enabled;
}

function job(data: PostPageEdgePurgeJobData, attemptsMade: number, attempts = 8) {
  return { data, attemptsMade, opts: { attempts } } as unknown as Job<PostPageEdgePurgeJobData>;
}

const urls = (n: number) =>
  Array.from({ length: n }, (_, i) => `https://cdn${i}.example/m/${i}.jpg`);

type Enqueued = [
  { kind: string; zoneId: string; tags: string[]; reason: string },
  { priority: number; delayMs: number; dedupeKey?: string },
];
const enqueued = () => mocks.enqueue.mock.calls as Enqueued[];

beforeEach(() => {
  vi.clearAllMocks();
  setEnabled(true);
  mocks.token = 'test-purge-token';
  mocks.enqueue.mockResolvedValue(true);
  cloudflareAlwaysSucceeds();
  vi.stubGlobal('fetch', fetchMock);
  resetRefusedMediaEdgePurgeMemory();
  redis.counters.clear();
  redis.fail = false;
});

describe('mediaEdgeTags', () => {
  it('names one URL by a hash of its normalised spelling', () => {
    expect(mediaUrlTag('HTTPS://Files.Example/a.jpg')).toBe(
      mediaUrlTag('https://files.example/a.jpg'),
    );
    expect(mediaUrlTag('https://files.example/a.jpg')).not.toBe(
      mediaUrlTag('https://files.example/b.jpg'),
    );
    expect(mediaUrlTag('https://files.example/a.jpg')).toMatch(/^mention-media-url:[0-9a-f]{32}$/);
    expect(normalizeMediaUrl('not a url')).toBe('not a url');
  });

  it('tags a response by URL, by host and by every parent domain of two labels or more', () => {
    expect(mediaResponseTags('https://media.files.example.social/a.jpg')).toEqual([
      mediaUrlTag('https://media.files.example.social/a.jpg'),
      'mention-media-host:media.files.example.social',
      'mention-media-host:files.example.social',
      'mention-media-host:example.social',
    ]);
    // Spelled the way a federation block compares hosts: lower case, no `www.`.
    expect(mediaResponseTags('https://WWW.Example.Social/a.jpg')).toContain(
      'mention-media-host:example.social',
    );
    // An address is only itself.
    expect(mediaResponseTags('http://203.0.113.7/a.jpg')).toEqual([
      mediaUrlTag('http://203.0.113.7/a.jpg'),
      'mention-media-host:203.0.113.7',
    ]);
  });

  it('adds the host a redirect ended on', () => {
    expect(
      mediaResponseTags('https://short.example/x', 'https://cdn.blocked.example/x.jpg'),
    ).toEqual(
      expect.arrayContaining([
        'mention-media-host:short.example',
        'mention-media-host:cdn.blocked.example',
        'mention-media-host:blocked.example',
      ]),
    );
  });

  it('purges a domain with one tag, and names only the URLs it does not cover', () => {
    const tags = mediaPurgeTags({
      domains: ['Example.Social'],
      urls: [
        'https://example.social/a.jpg',
        'https://files.example.social/b.jpg',
        'https://s3.cdn.example/c.jpg',
        'oxy-file-id',
      ],
    });
    expect(tags).toEqual([
      mediaHostTag('example.social'),
      mediaUrlTag('https://s3.cdn.example/c.jpg'),
    ]);
  });

  it('leaves a covered domain to its own call', () => {
    expect(
      mediaPurgeTags({
        urls: ['https://files.example.social/b.jpg', 'https://s3.cdn.example/c.jpg'],
        coveredDomains: ['example.social'],
      }),
    ).toEqual([mediaUrlTag('https://s3.cdn.example/c.jpg')]);
  });
});

describe('planMediaEdgePurge', () => {
  it('sends every tag to both API zones, 100 to a call', () => {
    expect(mediaEdgePurgeZoneIds()).toEqual([EARTH_ZONE, ORG_ZONE]);
    const plan = planMediaEdgePurge({ urls: urls(250) });
    expect(plan.tags).toHaveLength(250);
    expect(plan.calls.map((call) => [call.zoneId, call.tags.length])).toEqual([
      [EARTH_ZONE, 100],
      [EARTH_ZONE, 100],
      [EARTH_ZONE, 50],
      [ORG_ZONE, 100],
      [ORG_ZONE, 100],
      [ORG_ZONE, 50],
    ]);
    expect(CLOUDFLARE_PURGE_MAX_TAGS).toBe(100);
  });

  it('paces a zone after its first calls, inside the Free tag-purge rate', () => {
    const batches = MEDIA_EDGE_PURGE_BURST + 3;
    const plan = planMediaEdgePurge({ urls: urls(batches * CLOUDFLARE_PURGE_MAX_TAGS) });
    const earth = plan.calls.filter((call) => call.zoneId === EARTH_ZONE).map((c) => c.delayMs);
    expect(earth).toHaveLength(batches);
    expect(earth.slice(0, MEDIA_EDGE_PURGE_BURST)).toEqual(
      Array(MEDIA_EDGE_PURGE_BURST).fill(POST_PAGE_EDGE_PURGE_DELAY_MS),
    );
    expect(earth.slice(MEDIA_EDGE_PURGE_BURST)).toEqual(
      [1, 2, 3].map((step) => POST_PAGE_EDGE_PURGE_DELAY_MS + step * MEDIA_EDGE_PURGE_SPACING_MS),
    );
    // 5 a minute is Cloudflare's Free rate for tag purges.
    expect(MEDIA_EDGE_PURGE_SPACING_MS).toBeGreaterThanOrEqual(60_000 / 5);
    // The other zone is paced on its own schedule, not behind this one.
    expect(plan.calls.find((call) => call.zoneId === ORG_ZONE)?.delayMs).toBe(
      POST_PAGE_EDGE_PURGE_DELAY_MS,
    );
  });

  it('continues the pacing of a run that sends its tags in several purges', () => {
    const plan = planMediaEdgePurge({ tags: ['a', 'b'] }, MEDIA_EDGE_PURGE_BURST + 2);
    expect(plan.calls.map((call) => call.delayMs)).toEqual([
      POST_PAGE_EDGE_PURGE_DELAY_MS + 3 * MEDIA_EDGE_PURGE_SPACING_MS,
      POST_PAGE_EDGE_PURGE_DELAY_MS + 3 * MEDIA_EDGE_PURGE_SPACING_MS,
    ]);
  });

  it('a typical domain purge is one call per zone', () => {
    const plan = planMediaEdgePurge({ domains: ['spam.example'] });
    expect(plan.calls).toHaveLength(2);
  });
});

describe('purgeMediaEdge', () => {
  it('queues one media job per zone and batch, with its reason and priority', async () => {
    const result = await purgeMediaEdge({ urls: urls(3) }, 'media_moderation');

    expect(result).toEqual({ tags: 3, calls: 2, accepted: true });
    expect(enqueued().map(([data]) => data.zoneId)).toEqual([EARTH_ZONE, ORG_ZONE]);
    for (const [data, options] of enqueued()) {
      expect(data).toMatchObject({ kind: 'media', reason: 'media_moderation' });
      expect(data.tags).toEqual(urls(3).map(mediaUrlTag));
      expect(options.priority).toBe(POST_PAGE_EDGE_PURGE_PRIORITY_ACTION);
    }
  });

  it('queues a sweep behind a person’s own action', async () => {
    await purgeMediaEdge({ urls: urls(1) }, 'media_erasure', { priority: 'sweep' });
    expect(enqueued()[0][1].priority).toBe(POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP);
  });

  it('does nothing when the purge is off or there is nothing to name', async () => {
    setEnabled(false);
    expect(await purgeMediaEdge({ urls: urls(2) }, 'media_moderation')).toMatchObject({ calls: 0 });
    setEnabled(true);
    expect(await purgeMediaEdge({ urls: ['oxy-file-id'] }, 'media_moderation')).toMatchObject({
      calls: 0,
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('never rejects: a queue failure is counted and logged as given up', async () => {
    mocks.enqueue.mockRejectedValue(new Error('redis down'));

    await expect(purgeMediaEdge({ urls: urls(1) }, 'media_moderation')).resolves.toMatchObject({
      accepted: true,
    });

    expect(mocks.incrementCounter).toHaveBeenCalledWith(POST_PAGE_PURGE_FAILED_METRIC, 1, {
      reason: 'media_moderation',
      stage: 'enqueue',
    });
    expect(mocks.error).toHaveBeenCalledWith(
      POST_PAGE_PURGE_GAVE_UP_LOG,
      expect.objectContaining({ reason: 'media_moderation', stage: 'enqueue', tags: 1 }),
    );
  });

  it('reports a full queue, so a sweep is not taken for done', async () => {
    mocks.enqueue.mockRejectedValue(new QueueFullError('post-page-edge-purge', 'pending'));
    expect(await purgeMediaEdge({ urls: urls(1) }, 'media_domain_block')).toMatchObject({
      accepted: false,
    });
  });

  it('without a queue, makes one detached attempt instead', async () => {
    mocks.enqueue.mockResolvedValue(false);
    await purgeMediaEdge({ urls: urls(1) }, 'media_moderation');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe('runMediaEdgePurge and the job', () => {
  it('purges the tags in the zone and counts them by reason', async () => {
    const tags = urls(2).map(mediaUrlTag);
    await processPostPageEdgePurgeJob(
      job({ kind: 'media', zoneId: ORG_ZONE, tags, reason: 'media_domain_block' }, 0),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.cloudflare.com/client/v4/zones/${ORG_ZONE}/purge_cache`);
    expect(JSON.parse(String(init.body))).toEqual({ tags });
    expect(mocks.incrementCounter).toHaveBeenCalledWith(MEDIA_EDGE_PURGED_METRIC, 2, {
      reason: 'media_domain_block',
    });
  });

  it('leaves a retryable failure to the queue, and gives up loudly on the last attempt', async () => {
    cloudflareAnswers(429, { success: false, errors: [{ code: 10_000, message: 'rate limited' }] });
    const data: PostPageEdgePurgeJobData = {
      kind: 'media',
      zoneId: EARTH_ZONE,
      tags: [mediaHostTag('spam.example')],
      reason: 'media_domain_block',
    };

    await expect(processPostPageEdgePurgeJob(job(data, 0))).rejects.toThrow(/429/);
    expect(mocks.error).not.toHaveBeenCalled();

    await expect(processPostPageEdgePurgeJob(job(data, 7))).rejects.toThrow(/429/);
    expect(mocks.error).toHaveBeenCalledWith(
      POST_PAGE_PURGE_GAVE_UP_LOG,
      expect.objectContaining({ reason: 'media_domain_block', stage: 'purge', tags: 1 }),
    );
  });

  it('gives up at once on a refused token', async () => {
    cloudflareAnswers(403, { success: false, errors: [{ code: 10_000, message: 'auth' }] });
    await expect(
      processPostPageEdgePurgeJob(
        job({ kind: 'media', zoneId: EARTH_ZONE, tags: ['t'], reason: 'media_erasure' }, 0),
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.incrementCounter).toHaveBeenCalledWith(POST_PAGE_PURGE_FAILED_METRIC, 1, {
      reason: 'media_erasure',
      stage: 'purge',
    });
  });

  it('drops a job when the token is gone', async () => {
    mocks.token = undefined;
    await runMediaEdgePurge(EARTH_ZONE, ['t'], 'media_moderation');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('scheduleRefusedMediaEdgePurge', () => {
  it('purges the refused host once per process and day, deduplicated across the fleet', async () => {
    scheduleRefusedMediaEdgePurge('https://spam.example/a.jpg', 'https://spam.example/a.jpg');
    scheduleRefusedMediaEdgePurge('https://spam.example/b.jpg', 'https://spam.example/b.jpg');
    await vi.waitFor(() => expect(mocks.enqueue).toHaveBeenCalledTimes(2));

    for (const [data, options] of enqueued()) {
      expect(data).toMatchObject({
        tags: [mediaHostTag('spam.example')],
        reason: 'media_domain_block',
      });
      expect(options.dedupeKey).toMatch(
        /^media\|[0-9a-f]{32}\|\d+\|refused\|spam\.example\|\d{4}-\d{2}-\d{2}$/,
      );
    }
  });

  it('also names the asked-for URL when a redirect led to the blocked host', async () => {
    scheduleRefusedMediaEdgePurge('https://short.example/x', 'https://spam.example/x.jpg');
    await vi.waitFor(() => expect(mocks.enqueue).toHaveBeenCalled());
    expect(enqueued()[0][0].tags).toEqual([
      mediaHostTag('spam.example'),
      mediaUrlTag('https://short.example/x'),
    ]);
  });

  it('never throws', () => {
    mocks.enqueue.mockRejectedValue(new Error('redis down'));
    expect(() => scheduleRefusedMediaEdgePurge('::', '::')).not.toThrow();
    expect(() =>
      scheduleRefusedMediaEdgePurge('https://spam.example/a', 'https://spam.example/a'),
    ).not.toThrow();
  });
});

describe('the Free-plan purge budget, shared by the fleet', () => {
  const MINUTE = 60_000;
  const t0 = 1_000 * MINUTE + 5_000;

  it('knows mention.earth is Free and mention.org is not', () => {
    expect(isFreePlanZone(EARTH_ZONE)).toBe(true);
    expect(isFreePlanZone(ORG_ZONE)).toBe(false);
  });

  it('allows 4 calls a minute across every task, then names the wait to the next minute', async () => {
    const answers: number[] = [];
    // Every task increments the same Redis counter, so this is the fleet's count.
    for (let call = 0; call < FREE_PLAN_PURGES_PER_MINUTE + 2; call += 1) {
      answers.push(await reserveFreePlanPurges(1, t0));
    }
    expect(answers.slice(0, FREE_PLAN_PURGES_PER_MINUTE)).toEqual([0, 0, 0, 0]);
    for (const wait of answers.slice(FREE_PLAN_PURGES_PER_MINUTE)) {
      expect(wait).toBeGreaterThanOrEqual(MINUTE - 5_000);
      expect(wait).toBeLessThan(MINUTE - 5_000 + 1_000);
    }
    // A refused reservation gives its place back, and the next minute starts empty.
    expect(await reserveFreePlanPurges(1, t0 + MINUTE)).toBe(0);
    // Inside Cloudflare's 5 a minute, and two windows back to back inside its bucket of 25.
    expect(FREE_PLAN_PURGES_PER_MINUTE).toBeLessThan(5);
    expect(2 * FREE_PLAN_PURGES_PER_MINUTE).toBeLessThanOrEqual(25);
  });

  it('fails open when Redis cannot answer: the call goes ahead and a 429 is retried', async () => {
    redis.fail = true;
    expect(await reserveFreePlanPurges(1, t0)).toBe(0);
  });

  it('puts a Free-zone job back to wait, spending no attempt and calling nobody', async () => {
    for (let call = 0; call < FREE_PLAN_PURGES_PER_MINUTE; call += 1) {
      await reserveFreePlanPurges(1);
    }
    const moveToDelayed = vi.fn(async () => undefined);
    const waiting = {
      ...job({ kind: 'media', zoneId: EARTH_ZONE, tags: ['t'], reason: 'media_domain_block' }, 0),
      moveToDelayed,
    } as unknown as Job<PostPageEdgePurgeJobData>;

    await expect(processPostPageEdgePurgeJob(waiting, 'lock-token')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'lock-token');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('never holds a Business-zone job', async () => {
    for (let call = 0; call < FREE_PLAN_PURGES_PER_MINUTE; call += 1) {
      await reserveFreePlanPurges(1);
    }
    await processPostPageEdgePurgeJob(
      job({ kind: 'media', zoneId: ORG_ZONE, tags: ['t'], reason: 'media_domain_block' }, 0),
      'lock-token',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
