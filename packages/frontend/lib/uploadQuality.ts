import { oxyServices } from '@/lib/oxyServices';

export type UploadQuality = 'standard' | 'hd' | 'original';

// This key and the unwrapped string are shared with older Mention clients.
// A missing or unrecognized choice is not consent to recompress future photos.
const key = ['mention', 'upload-quality'] as const;

export async function readUploadQuality(): Promise<UploadQuality | null> {
  const value = await oxyServices.appData.get(...key);
  return value === 'standard' || value === 'hd' || value === 'original' ? value : null;
}

export async function saveUploadQuality(quality: UploadQuality) {
  const saved = await oxyServices.appData.set(...key, quality);
  if (saved !== quality) throw new Error('Upload quality was not saved');
  return saved;
}

export function effectiveUploadQuality(quality: UploadQuality | null, hasAccess: boolean) {
  return quality === 'original' && !hasAccess ? 'hd' : quality;
}
