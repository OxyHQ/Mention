import {
  currentReaderEpoch,
  MAX_READER_ENTRIES,
  patchPostTranslation,
  resetReaderState,
  setReaderFlag,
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

  expect(Object.keys(posts())).toHaveLength(MAX_READER_ENTRIES);
  expect(posts()['0']?.translation?.selectedTag).toBe('fr');
  expect(posts()['1']).toBeUndefined();
});

it('forgets everything on a viewer switch and drops writes started before it', () => {
  const epoch = currentReaderEpoch();
  patchPostTranslation('post-1', () => ({ selectedTag: 'en' }), epoch);
  setReaderFlag('notification-group:a', true);

  resetReaderState();
  // A translation the previous viewer asked for lands after the switch.
  patchPostTranslation('post-1', () => ({ selectedTag: 'en' }), epoch);

  expect(Object.keys(posts())).toHaveLength(0);
  expect(Object.keys(useReaderStateStore.getState().flags)).toHaveLength(0);
});
