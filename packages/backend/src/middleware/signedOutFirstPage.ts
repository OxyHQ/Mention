/**
 * A signed-out reader gets the first page of every list, and nothing after it.
 *
 * Owner rule (2026-12-12): someone with no session can scroll what was loaded,
 * but no list scrolls on forever. Paging is what an account is for (the app's
 * "Don't miss what's happening" call to action stands where a signed-out list
 * ends), and a crawler or a bot that could follow cursors could read every
 * feed, profile and thread page by page.
 *
 * Mounted once on the public API, after its authentication, so it covers every
 * paginated list there is now and every one added later, instead of each route
 * remembering to:
 *
 *  - A continuation (`cursor` or any `…Cursor`, `offset` past 0, `page` past 1)
 *    without a session is a 401 with the typed `signInRequired` error, never
 *    data. The first page needs no cursor, so nothing signed out ever sends one.
 *  - Every answer to a signed-out GET has its way to the next page taken out:
 *    `nextCursor` and `nextOffset` are null, `hasMore` false and `totalPages`
 *    at most 1, at the top of the body, in its `data` object and in either's
 *    `pagination`. The list itself, its items and every other field are left
 *    as they are, so a single post and a profile's header read exactly as
 *    before.
 *
 * Who counts as signed in is whoever the public API's authentication made
 * `req.user`: an Oxy session, and an MCP or capability token acting for an
 * account. ActivityPub's collections (`/ap/...`) are not on this router:
 * federation pages outboxes by protocol. The server-rendered pages crawlers
 * read (`webShell.routes.ts`) render a fixed first page and take no cursor.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { OxyAuthRequest } from '@oxy.so/core/server';

/** The typed error of a signed-out request for a page past the first. */
export const SIGN_IN_REQUIRED = 'signInRequired';

/** The fields that lead from one page to the next, and the value each takes signed out. */
const CONTINUATIONS: Readonly<Record<string, (value: unknown) => unknown>> = {
  nextCursor: () => null,
  nextOffset: () => null,
  hasMore: () => false,
  totalPages: (value) => (typeof value === 'number' ? Math.min(value, 1) : value),
};

function hasSession(req: Request): boolean {
  return Boolean((req as OxyAuthRequest).user?.id);
}

function firstValue(value: unknown): string | undefined {
  if (Array.isArray(value)) return firstValue(value[0]);
  return typeof value === 'string' ? value.trim() : undefined;
}

/** A number in the query past `floor` (`offset=20`, `page=2`); anything unreadable is not a continuation. */
function pastFloor(value: unknown, floor: number): boolean {
  const raw = firstValue(value);
  if (!raw) return false;
  const n = Number(raw);
  return Number.isFinite(n) && n > floor;
}

/**
 * Whether a request asks for a page after the first: a non-empty `cursor` (or
 * any parameter named `…Cursor`, as `withdrawalsCursor`), an `offset` past 0 or
 * a `page` past 1.
 */
export function asksPastFirstPage(query: Request['query']): boolean {
  for (const [key, value] of Object.entries(query ?? {})) {
    if ((key === 'cursor' || key.endsWith('Cursor')) && firstValue(value)) return true;
  }
  return pastFloor(query?.offset, 0) || pastFloor(query?.page, 1);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One object with its continuation fields closed; the same object when it has none. */
function closeLevel(level: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const [key, close] of Object.entries(CONTINUATIONS)) {
    if (!(key in level)) continue;
    out ??= { ...level };
    out[key] = close(level[key]);
  }
  const pagination = level.pagination;
  if (isPlainObject(pagination)) {
    const closed = closeLevel(pagination);
    if (closed !== pagination) {
      out ??= { ...level };
      out.pagination = closed;
    }
  }
  return out ?? level;
}

/**
 * A body with no way to its next page: the continuation fields of the body, of
 * its `data` object and of either's `pagination`. Copies what it changes and
 * never mutates the original, which may be a cached page shared by readers.
 */
export function withoutNextPage(body: unknown): unknown {
  if (!isPlainObject(body)) return body;
  const top = closeLevel(body);
  const data = top.data;
  if (!isPlainObject(data)) return top;
  const closedData = closeLevel(data);
  return closedData === data ? top : { ...top, data: closedData };
}

/** The middleware: see the top of this file. */
export const signedOutFirstPage: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (hasSession(req)) return next();

  if (asksPastFirstPage(req.query)) {
    res.set('Cache-Control', 'no-store');
    res.status(401).json({
      success: false,
      error: SIGN_IN_REQUIRED,
      message: 'Sign in to see more.',
    });
    return;
  }

  const json = res.json.bind(res);
  res.json = (body?: unknown) => {
    // Read again at send time: a route-level authentication may have run since.
    if (hasSession(req) || res.statusCode < 200 || res.statusCode >= 300) return json(body);
    return json(withoutNextPage(body));
  };
  next();
};
