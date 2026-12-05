import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { eq } from 'drizzle-orm';

/**
 * `/jobs/<slug>` as Clarity's crawler reads it. A published job must carry its
 * `JobPosting`: a page without one reads as a withdrawn listing and closes it.
 */
const { summaries } = vi.hoisted(() => ({ summaries: vi.fn() }));

vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn() },
  resolveUserSummaries: summaries,
}));

import { config } from '../config';
import webShellRoutes from '../routes/webShell.routes';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { mentionJobs } from '../db/schema';
import { createJob, type MentionJobRow } from '../db/jobs/jobRepository';

const EMPLOYER = 'job-page-employer';
const host = new URL(config.web.origin).hostname;

function makeApp() {
  const app = express();
  app.use('/', webShellRoutes);
  app.use((_req, res) => res.status(299).send('next'));
  return app;
}

function jsonLd(html: string): Record<string, unknown> | undefined {
  const match = /<script[^>]*type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  return match ? (JSON.parse(match[1]) as Record<string, unknown>) : undefined;
}

describe('webShell job page (integration)', () => {
  let published: MentionJobRow;
  let draft: MentionJobRow;

  beforeAll(async () => {
    await connectPostgres();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in this suite'));
    const job = {
      employerOxyUserId: EMPLOYER,
      authorOxyUserId: EMPLOYER,
      title: 'Graphic Designer',
      description: 'Design things people use.',
      applicationMode: 'mention' as const,
      workplaceType: 'remote' as const,
      skills: [],
    };
    published = await createJob({ ...job, publish: true });
    draft = await createJob({ ...job, title: 'Unpublished' });
  });

  afterAll(async () => {
    await getDb().delete(mentionJobs).where(eq(mentionJobs.employerOxyUserId, EMPLOYER));
    vi.restoreAllMocks();
    await closePostgres();
  });

  const named = () =>
    summaries.mockResolvedValue(
      new Map([[EMPLOYER, { user: { username: 'oxy', name: { displayName: 'Oxy' } } }]]),
    );

  it('serves a published job with its JobPosting, indexable and self-canonical', async () => {
    named();
    const res = await request(makeApp()).get(`/jobs/${published.slug}`).set('Host', host);

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      `rel="canonical" href="${config.web.origin}/jobs/${published.slug}"`,
    );
    expect(res.text).not.toContain('noindex');
    expect(jsonLd(res.text)).toMatchObject({
      '@type': 'JobPosting',
      title: 'Graphic Designer',
      identifier: { value: published.id },
      hiringOrganization: { name: 'Oxy' },
      url: `${config.web.origin}/jobs/${published.slug}`,
    });
  });

  it('asks for a retry rather than name an employer it could not resolve', async () => {
    summaries.mockRejectedValue(new Error('Oxy is down'));
    const res = await request(makeApp()).get(`/jobs/${published.slug}`).set('Host', host);

    expect(res.status).toBe(503);
    expect(jsonLd(res.text)).toBeUndefined();
  });

  it('leaves the app its own paths, drafts and the API host', async () => {
    named();
    const app = makeApp();
    for (const path of ['/jobs/mine', `/jobs/${draft.slug}`]) {
      expect((await request(app).get(path).set('Host', host)).status).toBe(299);
    }
    const api = await request(app)
      .get(`/jobs/${published.slug}`)
      .set('Host', new URL(config.web.apiOrigin).hostname);
    expect(api.status).toBe(299);
  });
});
