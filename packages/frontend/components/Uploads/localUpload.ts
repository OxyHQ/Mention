import type { AssetUploadOptions } from '@oxy.so/core';
import { currentAccountId } from '@/lib/accountScope';
import { oxyServices } from '@/lib/oxyServices';

/** Local files only. Oxy's media picker returns assets that have already been uploaded. */
export interface LocalCapture {
  uri: string;
  kind: 'image' | 'video';
  mimeType: string;
  name?: string;
  file?: File;
}

export function uploadOwner() {
  const viewer = currentAccountId();
  if (!viewer) return null;
  const epoch = oxyServices.http.getSessionEpoch();
  return {
    viewer,
    active: () => currentAccountId() === viewer && oxyServices.http.getSessionEpoch() === epoch,
  };
}

export type UploadOwner = NonNullable<ReturnType<typeof uploadOwner>>;

export async function uploadLocalMedia(
  capture: LocalCapture,
  owner: UploadOwner,
  options: Pick<AssetUploadOptions, 'signal' | 'onStageProgress'> = {},
) {
  const current = () => !options.signal?.aborted && owner.active();
  if (!current()) return;
  const canResize =
    capture.kind === 'image' &&
    (capture.mimeType === 'image/jpeg' || capture.mimeType === 'image/png') &&
    /^(?:file:\/\/|blob:)/.test(capture.uri);
  // Only preparation can fall back to the source. Never retry a transport error here.
  const prepared = canResize
    ? await import('./preparePhoto')
        .then(({ preparePhoto }) => preparePhoto(capture, owner.viewer, current))
        .catch(() => undefined)
    : undefined;
  try {
    if (!current()) return;
    const file = prepared?.file ??
      capture.file ?? {
        uri: capture.uri,
        type: capture.mimeType,
        name: capture.name ?? capture.uri.split('/').pop(),
      };
    const result = await oxyServices.assets.upload(file, { ...options, visibility: 'private' });
    return current() ? result : undefined;
  } finally {
    prepared?.release();
  }
}
