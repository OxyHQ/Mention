import type { LocalCapture } from './localUpload';

export async function photoHeader({ file, uri, mimeType }: LocalCapture, limit: number) {
  if (!uri.startsWith('blob:') || !file || file.type !== mimeType || file.size <= limit) return;
  return { size: file.size, bytes: new Uint8Array(await file.slice(0, limit).arrayBuffer()) };
}

export async function encodedPhoto(uri: string, type: string, name: string) {
  if (!uri.startsWith('blob:')) return;
  try {
    const blob = await (await fetch(uri)).blob();
    if (blob.type !== type) return;
    const file = new File([blob], name, { type });
    return { file, size: file.size, release() {} };
  } finally {
    URL.revokeObjectURL(uri);
  }
}
