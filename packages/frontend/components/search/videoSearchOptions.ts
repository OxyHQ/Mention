import {
  POST_SEARCH_SORTS,
  SEARCH_UPLOAD_DATES,
  VIDEO_SEARCH_DURATIONS,
  VIDEO_SEARCH_ORIENTATIONS,
  type PostSearchVideoFilters,
} from '@mention/shared-types/search';

export const videoFilterGroups = [
  { id: 'uploadDate', label: 'uploadDate', options: SEARCH_UPLOAD_DATES, any: 'anyTime' },
  { id: 'duration', label: 'duration', options: VIDEO_SEARCH_DURATIONS, any: 'anyDuration' },
  {
    id: 'orientation',
    label: 'orientation',
    options: VIDEO_SEARCH_ORIENTATIONS,
    any: 'anyOrientation',
  },
  { id: 'sort', label: 'sortBy', options: POST_SEARCH_SORTS, any: null },
] as const;

/** Only the menu's own options may enter a search request from a link. */
export function readVideoSearchFilters(params: Record<string, unknown>): PostSearchVideoFilters {
  let filters: PostSearchVideoFilters = {};
  if (params.tab !== 'videos') return filters;
  for (const { id, options } of videoFilterGroups) {
    const value = options.find((option) => option === params[id]);
    if (value && value !== 'relevance') filters = { ...filters, [id]: value };
  }
  return filters;
}

/** Expo merges parameters. Explicitly remove any filter the reader cleared. */
export function changedVideoFilters(
  previous: PostSearchVideoFilters,
  current: PostSearchVideoFilters,
) {
  let updates: Record<string, string | undefined> | undefined;
  for (const { id } of videoFilterGroups) {
    if (previous[id] !== current[id]) updates = { ...updates, [id]: current[id] };
  }
  return updates;
}
