import { lazy } from 'react';

// The route and picker share one dynamic import. Two static
// imports from separate routes would move the whole grid into Metro's entry.
const archive = () => import('./StoryArchive');
export const StoryArchive = lazy(archive);
export const ArchivePicker = lazy(() =>
  archive().then((module) => ({ default: module.ArchivePicker })),
);
