import { lazy } from 'react';

export const GalleryViewer = lazy(() =>
  import('@oxy.so/bloom/zoomable-media-gallery').then((module) => ({
    default: module.ZoomableMediaGallery,
  })),
);
