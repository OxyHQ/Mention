import { Image } from 'react-native';
import { readMentionPlusAccess } from '@/lib/mentionPlusAccess';
import { oxyServices } from '@/lib/oxyServices';
import { effectiveUploadQuality, readUploadQuality } from '@/lib/uploadQuality';
import type { LocalCapture } from './localUpload';
import { encodedPhoto, photoHeader } from './photoFile';

const profiles = {
  standard: { side: 1280, bytes: 1024 * 1024, compress: 0.8 },
  hd: { side: 2560, bytes: 4 * 1024 * 1024, compress: 0.88 },
};

// Use a bounded prefix. If pixel data hasn't started yet we can't rule out a
// late animation, color profile or gain map declaration. Leave the source alone.
export function isSimplePhoto(type: string, bytes: Uint8Array): boolean {
  const header = new TextDecoder().decode(bytes);
  if (type === 'image/png') {
    return (
      [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte) &&
      bytes[11] === 13 &&
      header.startsWith('IHDR', 12) &&
      bytes[24] === 8 &&
      header.includes('IDAT') &&
      !/acTL|fcTL|cICP|cLLi|mDCv|iCCP|eXIf/.test(header)
    );
  }
  return (
    type === 'image/jpeg' &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes.some(
      (byte, i) =>
        byte === 255 && (bytes[i + 1] === 192 || bytes[i + 1] === 194) && bytes[i + 4] === 8,
    ) &&
    bytes.some((byte, i) => byte === 255 && bytes[i + 1] === 218) &&
    !bytes.some((byte, i) => i > 0 && byte === 255 && bytes[i + 1] === 216) &&
    !/gain.?map|MPF|XMP|HDR|ICC_PROFILE|motionphoto|GCamera:|ns\.adobe\.com/i.test(header)
  );
}

export async function preparePhoto(capture: LocalCapture, viewer: string, current: () => boolean) {
  if (!current()) return;
  const chosen = await readUploadQuality();
  if (!chosen || !current()) return;
  const access = chosen === 'original' && (await readMentionPlusAccess(oxyServices, viewer));
  const quality = effectiveUploadQuality(chosen, access);
  if (!quality || quality === 'original' || !current()) return;
  const { uri, mimeType } = capture;
  const header = await photoHeader(capture, 32 * 1024);
  if (!header || !current() || !isSimplePhoto(mimeType, header.bytes)) return;
  const { side, bytes, compress } = profiles[quality];
  // React Native Web supports the callback overload only.
  const longest = await new Promise<number>((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve(width > 0 && height > 0 ? Math.max(width, height) : 0),
      reject,
    );
  });
  const fits = longest <= side;
  const png = mimeType === 'image/png';
  if (
    !current() ||
    !Number.isFinite(longest) ||
    !longest ||
    (fits && (png || header.size <= bytes))
  )
    return;

  // Use the same async entry as Oxy's avatar editor. Load it only for photos
  // that actually need encoding.
  const { ImageManipulator, SaveFormat } = await import('expo-image-manipulator');
  if (!current()) return;
  // Expo applies the display orientation while downsampling. PNG keeps its alpha.
  const context = ImageManipulator.manipulate(uri, { maxWidth: side, maxHeight: side });
  try {
    const image = await context.renderAsync();
    try {
      if (!current()) return;
      const result = await image.saveAsync(
        png ? { format: SaveFormat.PNG } : { format: SaveFormat.JPEG, compress },
      );
      if (result.uri === uri) return;
      const encoded = await encodedPhoto(
        result.uri,
        mimeType,
        capture.name ?? capture.file?.name ?? (png ? 'photo.png' : 'photo.jpg'),
      );
      if (!encoded) return;
      if (!current() || !(encoded.size > 0) || (fits && encoded.size >= header.size)) {
        encoded.release();
        return;
      }
      return encoded;
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}
