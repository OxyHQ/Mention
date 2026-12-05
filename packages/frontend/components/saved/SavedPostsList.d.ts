// tsc's view of the list's MODULE fork. Metro and Jest resolve `SavedPostsList.native.bloom` or
// `SavedPostsList.web.bloom` from `@/components/saved/SavedPostsList`: a `.d.ts` is no source file
// to them, where a base `SavedPostsList.tsx` would win over both (`tsx` comes before `bloom`).
export { SavedPostsList } from './SavedPostsList.web.bloom';
export type { SavedPost, SavedPostsListProps } from './SavedPostsList.types';
