import { forwardRef, Suspense, useCallback, useImperativeHandle, useRef, useState } from 'react';
import type {
  ZoomableMediaGalleryHandle,
  ZoomableMediaGalleryProps,
} from '@oxy.so/bloom/zoomable-media-gallery';
import { GalleryViewer } from './GalleryViewer';

type OpenArgs = Parameters<ZoomableMediaGalleryHandle['open']>;

/**
 * Bloom's `ZoomableMediaGallery`, mounted the first time it is OPENED.
 *
 * The gallery is a full viewer — pager, pinch/pan gestures, shared values,
 * keyboard handling — and holds ~100 hook slots while it sits closed. A feed
 * row with an image mounted one eagerly, so every image row in a fling paid for
 * a viewer almost nobody opens (issue #1103, measured with the row-cost
 * harness). It renders through Bloom's `Portal`, so WHERE it mounts changes
 * nothing about how it looks; only WHEN it mounts moves.
 *
 * The first `open()` loads the viewer. Replay the call as soon as its ref
 * attaches, keeping the original press coordinates even if the download took
 * a moment. A later tap supersedes one still waiting for the same viewer.
 */
export const LazyZoomableGallery = forwardRef<
  ZoomableMediaGalleryHandle,
  ZoomableMediaGalleryProps
>(function LazyZoomableGallery(props, ref) {
  const galleryRef = useRef<ZoomableMediaGalleryHandle>(null);
  const pending = useRef<OpenArgs | null>(null);
  const [mounted, setMounted] = useState(false);

  useImperativeHandle(
    ref,
    () => ({
      open: (...args: OpenArgs) => {
        if (galleryRef.current) {
          galleryRef.current.open(...args);
          return;
        }
        pending.current = args;
        setMounted(true);
      },
    }),
    [],
  );

  const attach = useCallback((gallery: ZoomableMediaGalleryHandle | null) => {
    galleryRef.current = gallery;
    if (!gallery || !pending.current) return;
    const args = pending.current;
    pending.current = null;
    gallery.open(...args);
  }, []);

  return mounted ? (
    <Suspense fallback={null}>
      <GalleryViewer ref={attach} {...props} />
    </Suspense>
  ) : null;
});
