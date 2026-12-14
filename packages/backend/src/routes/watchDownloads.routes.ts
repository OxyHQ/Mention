import { Router, type Request, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { OxyAuthRequest } from '@oxy.so/core/server';
import {
  canDownloadVideo,
  issueVideoDownload,
  redeemVideoDownload,
} from '../services/watch/watchDownloads';
import { ApiError } from '../utils/error';

export const watchDownloads = Router();

function downloadHeaders(res: Response) {
  res.set({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
}

// Never log the URL, an upstream exception or a ticket.
function failure(res: Response, error: unknown) {
  if (res.headersSent) return res.destroy();
  if (error instanceof ApiError) {
    return res.status(error.statusCode).json({ message: error.message, code: error.code });
  }
  return res.status(503).json({ message: 'Download unavailable', code: 'DOWNLOAD_UNAVAILABLE' });
}

function checkVideo(probe: boolean) {
  return async (req: OxyAuthRequest, res: Response) => {
    downloadHeaders(res);
    if (req.method !== 'GET') return res.sendStatus(405);
    const { postId, mediaIndex } = req.params;
    if (typeof postId !== 'string' || typeof mediaIndex !== 'string') return res.sendStatus(400);
    try {
      if (probe) return res.json({ allowed: await canDownloadVideo(req, postId, mediaIndex) });
      return res.json(await issueVideoDownload(req, postId, mediaIndex));
    } catch (error) {
      return failure(res, error);
    }
  };
}

watchDownloads.get('/:postId/:mediaIndex/eligibility', checkVideo(true));
watchDownloads.get('/:postId/:mediaIndex', checkVideo(false));

/** A native browser opening the one-use URL has no Mention bearer. GETDEL claims it once. */
export async function downloadVideoFile(req: Request, res: Response) {
  downloadHeaders(res);
  if (req.method !== 'GET') return res.sendStatus(405);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const file = await redeemVideoDownload(String(req.params.token), controller.signal);
    clearTimeout(timer);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename="mention-video.${file.extension}"`,
      'Content-Length': String(file.size),
    });
    await pipeline(file.body, res);
  } catch (error) {
    return failure(res, error);
  } finally {
    clearTimeout(timer);
  }
}
