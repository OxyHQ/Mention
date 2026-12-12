import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  SIGN_IN_REQUIRED,
  asksPastFirstPage,
  signedOutFirstPage,
  withoutNextPage,
} from '../middleware/signedOutFirstPage';

/**
 * Signed out, every list is its first page (owner rule, 2026-12-12): no answer
 * carries a way to the next page, and asking for one is a 401 `signInRequired`.
 */

/** An app shaped like the public API: authentication (a session when `as` names one), then the gate, then lists. */
function appFor(as?: string) {
  const app = express();
  const auth: RequestHandler = (req, _res, next) => {
    if (as) (req as unknown as { user: { id: string } }).user = { id: as };
    next();
  };
  app.use(auth, signedOutFirstPage);
  app.get('/cursor-list', (_req, res) => {
    res.json({ items: [{ id: 'a', hasMore: true }], hasMore: true, nextCursor: 'c2' });
  });
  app.get('/enveloped', (_req, res) => {
    res.json({
      success: true,
      data: { items: [1, 2], hasMore: true, nextCursor: 'c2', slices: [] },
    });
  });
  app.get('/offset-list', (_req, res) => {
    res.json({ hashtags: ['x'], pagination: { offset: 0, limit: 20, hasMore: true } });
  });
  app.get('/paged-list', (_req, res) => {
    res.json({ items: [1], page: 1, totalPages: 7, hasMore: true });
  });
  app.get('/recommendations', (_req, res) => {
    res.json({ recommendations: [1], nextCursor: 'o:20', nextOffset: 20, hasMore: true });
  });
  app.get('/post', (_req, res) => {
    res.json({ id: 'p1', text: 'hello', stats: { likes: 3 } });
  });
  app.get('/missing', (_req, res) => {
    res.status(404).json({ message: 'Not found', hasMore: true });
  });
  return app;
}

describe('a signed-out list', () => {
  it('returns its first page with no next cursor', async () => {
    const res = await request(appFor()).get('/cursor-list').expect(200);
    expect(res.body).toEqual({
      items: [{ id: 'a', hasMore: true }],
      hasMore: false,
      nextCursor: null,
    });
  });

  it('closes the next page inside the `data` envelope', async () => {
    const res = await request(appFor()).get('/enveloped').expect(200);
    expect(res.body.data).toEqual({ items: [1, 2], hasMore: false, nextCursor: null, slices: [] });
  });

  it('closes offset, page and recommendation paging', async () => {
    const offset = await request(appFor()).get('/offset-list').expect(200);
    expect(offset.body.pagination).toEqual({ offset: 0, limit: 20, hasMore: false });

    const paged = await request(appFor()).get('/paged-list').expect(200);
    expect(paged.body).toEqual({ items: [1], page: 1, totalPages: 1, hasMore: false });

    const people = await request(appFor()).get('/recommendations').expect(200);
    expect(people.body).toEqual({
      recommendations: [1],
      nextCursor: null,
      nextOffset: null,
      hasMore: false,
    });
  });

  it('answers a cursor with 401 signInRequired, never data', async () => {
    for (const query of [
      'cursor=c2',
      'cursor=c2&limit=20',
      'withdrawalsCursor=w2',
      'offset=20',
      'page=2',
      'cursor=a&cursor=b',
    ]) {
      const res = await request(appFor()).get(`/cursor-list?${query}`).expect(401);
      expect(res.body).toEqual({
        success: false,
        error: SIGN_IN_REQUIRED,
        message: 'Sign in to see more.',
      });
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('serves the first page however the first page is spelled', async () => {
    for (const query of ['', 'cursor=', 'offset=0', 'page=1', 'page=abc', 'limit=50']) {
      await request(appFor()).get(`/cursor-list?${query}`).expect(200);
    }
  });

  it('leaves a single post and an error as they are', async () => {
    const post = await request(appFor()).get('/post').expect(200);
    expect(post.body).toEqual({ id: 'p1', text: 'hello', stats: { likes: 3 } });

    const missing = await request(appFor()).get('/missing').expect(404);
    expect(missing.body).toEqual({ message: 'Not found', hasMore: true });
  });
});

describe('a signed-in list', () => {
  it('keeps its next cursor and pages on', async () => {
    const first = await request(appFor('reader')).get('/cursor-list').expect(200);
    expect(first.body).toEqual({
      items: [{ id: 'a', hasMore: true }],
      hasMore: true,
      nextCursor: 'c2',
    });

    const next = await request(appFor('reader')).get('/enveloped?cursor=c2').expect(200);
    expect(next.body.data.nextCursor).toBe('c2');
    await request(appFor('reader')).get('/paged-list?page=2').expect(200);
  });
});

describe('the continuation test', () => {
  it('names a page past the first', () => {
    expect(asksPastFirstPage({ cursor: 'x' })).toBe(true);
    expect(asksPastFirstPage({ requestViewsCursor: 'x' })).toBe(true);
    expect(asksPastFirstPage({ offset: '1' })).toBe(true);
    expect(asksPastFirstPage({ page: '2' })).toBe(true);
    expect(asksPastFirstPage({})).toBe(false);
    expect(asksPastFirstPage({ cursor: '  ' })).toBe(false);
    expect(asksPastFirstPage({ offset: '0', page: '1', limit: '100' })).toBe(false);
    expect(asksPastFirstPage({ descriptor: 'for_you', relatedTo: 'p1' })).toBe(false);
  });

  it('never mutates the page it closes (a cached page is shared by readers)', () => {
    const cached = { success: true, data: { items: [1], hasMore: true, nextCursor: 'c2' } };
    const closed = withoutNextPage(cached) as typeof cached;
    expect(closed.data).toEqual({ items: [1], hasMore: false, nextCursor: null });
    expect(cached.data).toEqual({ items: [1], hasMore: true, nextCursor: 'c2' });
    // A body with nothing to close is the same body.
    const post = { id: 'p1' };
    expect(withoutNextPage(post)).toBe(post);
    expect(withoutNextPage([1, 2])).toEqual([1, 2]);
  });
});
