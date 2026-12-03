import {
  ThreadPreferencesStore$$shared as store,
  ThreadPreferencesStore$load,
  ThreadPreferencesStore$setSortOrder,
  ThreadPreferencesStore$setTreeView,
  ThreadPreferencesStore$setVoteStyle,
  type ReplySortOrder,
  type VoteStyle,
} from '@/Sources/MentionSettings/ThreadPreferencesStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { Storage } from '@/utils/storage';
import { STORAGE_KEYS } from '@/lib/constants';

/** The order a post's replies come in. */
export type SortOrder = ReplySortOrder;

/** How a post's like control renders — a heart, or an up/down vote pill. */
export type { VoteStyle };

export const SORT_TO_API: Record<SortOrder, string> = {
  top: 'best',
  oldest: 'oldest',
  newest: 'recent',
};

export const SORT_OPTIONS: { value: SortOrder; labelKey: string; defaultLabel: string }[] = [
  { value: 'top', labelKey: 'replyPreferences.sortTop', defaultLabel: 'Top replies first' },
  {
    value: 'oldest',
    labelKey: 'replyPreferences.sortOldest',
    defaultLabel: 'Oldest replies first',
  },
  {
    value: 'newest',
    labelKey: 'replyPreferences.sortNewest',
    defaultLabel: 'Newest replies first',
  },
];

interface ThreadPreferencesState {
  treeView: boolean;
  sortOrder: SortOrder;
  voteStyle: VoteStyle;
  loaded: boolean;
  setTreeView: (value: boolean) => void;
  setSortOrder: (value: SortOrder) => void;
  setVoteStyle: (value: VoteStyle) => void;
  load: () => Promise<void>;
}

/*
 * The reader's thread preferences, for TS: a facade over
 * `Sources/MentionSettings/ThreadPreferencesStore.bloom`'s `ThreadPreferencesStore.shared`, the
 * store `.bloom` readers (the reply sheet, the settings page) and Android read directly. Its
 * defaults, the values it accepts from storage and the one read live there; this file gives it
 * the app's storage.
 */

store.reader = async () => {
  const [treeView, sortOrder, voteStyle] = await Promise.all([
    Storage.get<unknown>(STORAGE_KEYS.THREAD_TREE_VIEW),
    Storage.get<unknown>(STORAGE_KEYS.THREAD_SORT),
    Storage.get<unknown>(STORAGE_KEYS.VOTE_STYLE),
  ]);
  return {
    treeView: typeof treeView === 'boolean' ? treeView : undefined,
    sortOrder: typeof sortOrder === 'string' ? sortOrder : undefined,
    voteStyle: typeof voteStyle === 'string' ? voteStyle : undefined,
  };
};
store.saveTreeView = (value: boolean) => {
  Storage.set(STORAGE_KEYS.THREAD_TREE_VIEW, value);
};
store.saveSortOrder = (value: SortOrder) => {
  Storage.set(STORAGE_KEYS.THREAD_SORT, value);
};
store.saveVoteStyle = (value: VoteStyle) => {
  Storage.set(STORAGE_KEYS.VOTE_STYLE, value);
};

const actions = {
  setTreeView: (value: boolean) => ThreadPreferencesStore$setTreeView(store, value),
  setSortOrder: (value: SortOrder) => ThreadPreferencesStore$setSortOrder(store, value),
  setVoteStyle: (value: VoteStyle) => ThreadPreferencesStore$setVoteStyle(store, value),
  load: () => ThreadPreferencesStore$load(store),
};

export const useThreadPreferencesStore = observableStore<typeof store, ThreadPreferencesState>(
  store,
  ['treeView', 'sortOrder', 'voteStyle', 'loaded'],
  () => ({
    treeView: store.treeView,
    sortOrder: store.sortOrder,
    voteStyle: store.voteStyle,
    loaded: store.loaded,
    ...actions,
  }),
);

// Load preferences from storage on first import
void actions.load();

/**
 * Convenience hook that returns just the preference values (backward-compatible).
 */
export function useThreadPreferences(): { treeView: boolean; sortOrder: SortOrder } {
  const treeView = useThreadPreferencesStore((s) => s.treeView);
  const sortOrder = useThreadPreferencesStore((s) => s.sortOrder);
  return { treeView, sortOrder };
}
