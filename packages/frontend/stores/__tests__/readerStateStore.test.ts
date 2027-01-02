import {
  currentReaderEpoch,
  MAX_READER_ENTRIES,
  patchPostTranslation,
  resetReaderState,
  setReaderFlag,
  setRecommendationFeedback,
  useReaderStateStore,
} from '../readerStateStore';

const posts = () => useReaderStateStore.getState().posts;

beforeEach(() => {
  resetReaderState();
});

it('keeps the most recent entries and evicts the oldest past the cap', () => {
  for (let i = 0; i <= MAX_READER_ENTRIES; i += 1) {
    patchPostTranslation(String(i), () => ({ selectedTag: 'en' }));
  }
  // Touching an old entry makes it the newest, so the next one out is `1`.
  patchPostTranslation('0', () => ({ selectedTag: 'fr' }));

  expect(posts().size).toBe(MAX_READER_ENTRIES);
  expect(posts().get('0')?.translation?.selectedTag).toBe('fr');
  expect(posts().has('1')).toBe(false);
});

it('forgets everything on a viewer switch and drops writes started before it', () => {
  const epoch = currentReaderEpoch();
  patchPostTranslation('post-1', () => ({ selectedTag: 'en' }), epoch);
  setReaderFlag('notification-group:a', true);

  resetReaderState();
  // A translation the previous viewer asked for lands after the switch.
  patchPostTranslation('post-1', () => ({ selectedTag: 'en' }), epoch);

  expect(posts().size).toBe(0);
  expect(useReaderStateStore.getState().flags.size).toBe(0);
});

it('bounds recommendation removals, preserves unaffected sets and clears each surface on undo', () => {
  const hidden = () => useReaderStateStore.getState().hiddenRecommendations;
  setRecommendationFeedback('keep', 'photos');
  const photos = hidden().get('photos');
  for (let i = 0; i <= MAX_READER_ENTRIES; i++) setRecommendationFeedback(String(i), 'videos');
  expect(hidden().get('videos')?.size).toBe(MAX_READER_ENTRIES);
  expect(hidden().get('videos')?.has('0')).toBe(false);
  setRecommendationFeedback('1', 'for_you');
  setRecommendationFeedback('1', null);
  expect(hidden().has('for_you')).toBe(false);
  expect(hidden().get('videos')?.has('1')).toBe(false);
  expect(hidden().get('photos')).toBe(photos);
  resetReaderState();
  expect(hidden().size).toBe(0);
});
