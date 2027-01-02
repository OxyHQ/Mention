import { File } from 'expo-file-system';
import type { LocalCapture } from './localUpload';

export async function photoHeader({ uri }: LocalCapture, limit: number) {
  if (!uri.startsWith('file://')) return;
  const source = new File(uri);
  const size = source.size;
  if (!(size > limit)) return;
  const handle = source.open();
  try {
    return { size, bytes: await handle.readBytes(limit) };
  } finally {
    handle.close();
  }
}

export async function encodedPhoto(uri: string, type: string, name: string) {
  const file = new File(uri);
  return {
    file: { uri, type, name },
    size: file.size,
    release() {
      try {
        file.delete();
      } catch {
        // The OS can evict the temporary cache file before cleanup.
      }
    },
  };
}
