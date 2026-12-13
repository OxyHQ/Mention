/**
 * The app's JSON parser, except for an inline media upload (`POST /posts/intent-media`): that body (a file as
 * base64, up to `INLINE_MEDIA_MAX_JSON_BYTES`) is far past the app's 1 MB JSON limit, so the route reads it
 * itself, after authentication and its rate limit (`routes/intentMedia.ts`). No one unauthenticated can make
 * the app read a large body.
 */

import type { Request, RequestHandler } from 'express';

/** Whether the request is an inline media upload, whose body its route reads. */
export function isInlineMediaUpload(req: Pick<Request, 'method' | 'path'>): boolean {
  return req.method === 'POST' && /^\/posts\/intent-media\/?$/.test(req.path);
}

/** `jsonBody` for every request but an inline media upload. */
export function jsonExceptInlineMedia(jsonBody: RequestHandler): RequestHandler {
  return (req, res, next) => (isInlineMediaUpload(req) ? next() : jsonBody(req, res, next));
}
