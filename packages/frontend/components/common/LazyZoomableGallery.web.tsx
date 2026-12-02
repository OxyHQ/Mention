import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type {
  ZoomableMediaGalleryHandle,
  ZoomableMediaGalleryProps,
} from '@oxy.so/bloom/zoomable-media-gallery';

type OpenArgs = Parameters<ZoomableMediaGalleryHandle['open']>;

/**
 * The web half of `./LazyZoomableGallery`: the same viewer, mounted the first
 * time it is OPENED, and on web also DOWNLOADED apart from the page.
 *
 * Bloom's gallery (pager, pinch/pan gestures, keyboard handling) is ~26 KB of
 * JavaScript that every feed row with an image imports and almost nobody opens.
 * On web it is its own chunk, requested once the page is idle after the first
 * gallery owner mounts, so it is normally there by the first tap; a tap that
 * comes sooner opens the viewer as soon as the chunk arrives. The first `open()`
 * is replayed with its arguments once the viewer's handle exists, before paint,
 * exactly as the native half does; later opens go straight through.
 *
 * Native keeps the static import (`./LazyZoomableGallery.tsx`): Metro inlines
 * `import()` there, so a chunk would save nothing.
 */
const loadGallery = () =>
  import('@oxy.so/bloom/zoomable-media-gallery').then((module) => ({
    default: module.ZoomableMediaGallery,
  }));
const ZoomableMediaGallery = lazy(loadGallery);

let galleryRequested = false;
function requestGalleryWhenIdle(): void {
  if (galleryRequested) return;
  galleryRequested = true;
  const load = () => {
    loadGallery().catch(() => {
      galleryRequested = false;
    });
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(load);
  else setTimeout(load, 1);
}

export const LazyZoomableGallery = forwardRef<
  ZoomableMediaGalleryHandle,
  ZoomableMediaGalleryProps
>(function LazyZoomableGallery(props, ref) {
  const galleryRef = useRef<ZoomableMediaGalleryHandle | null>(null);
  const pendingRef = useRef<OpenArgs | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(requestGalleryWhenIdle, []);

  useImperativeHandle(
    ref,
    () => ({
      open: (...args: OpenArgs) => {
        if (galleryRef.current) {
          galleryRef.current.open(...args);
          return;
        }
        pendingRef.current = args;
        setMounted(true);
      },
    }),
    [],
  );

  // The viewer's handle arrives when the lazy chunk has rendered, which may be
  // after the open that mounted it: replay that open the moment it exists.
  const attach = useCallback((handle: ZoomableMediaGalleryHandle | null) => {
    galleryRef.current = handle;
    const pending = pendingRef.current;
    if (handle && pending) {
      pendingRef.current = null;
      handle.open(...pending);
    }
  }, []);

  return mounted ? (
    <Suspense fallback={null}>
      <ZoomableMediaGallery ref={attach} {...props} />
    </Suspense>
  ) : null;
});
