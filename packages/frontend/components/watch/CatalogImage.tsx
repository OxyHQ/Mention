import { useState, type ComponentProps, type ReactNode } from 'react';
import { Image } from 'expo-image';
import type { FilmImage } from '@mention/shared-types/film';

type CatalogImageProps = Omit<ComponentProps<typeof Image>, 'source' | 'onError'> & {
  image: FilmImage;
  rendition?: string;
  fallback?: ReactNode;
};

/** A rendition can be unavailable while its original still works. Keep the
 * failure keyed to the URL so changing film or language restores the image. */
export function CatalogImage({ image, rendition, fallback, ...props }: CatalogImageProps) {
  const [failed, setFailed] = useState<string>();
  const source = rendition && rendition !== failed ? rendition : image.url;
  if (!image.url || failed === image.url) return fallback ?? null;
  return <Image {...props} source={source} onError={() => setFailed(source)} />;
}
