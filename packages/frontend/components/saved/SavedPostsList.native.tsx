import { useCallback } from 'react';
import { VirtualList } from '@oxy.so/bloom/list';
import PostItem from '@/components/Feed/PostItem';
import { useOpenPostEngagement } from '@/components/Post/postEngagementContext';
import type { SavedPost, SavedPostsListProps } from './SavedPostsList.types';
import { Embed, VStack, toElement } from '@oxy.so/bloom-language';

const keyExtractor = (post: SavedPost) => post.id;
const getItemType = () => 'saved-post';

export default function SavedPostsList({
  posts,
  empty,
  footer,
  onEndReached,
  onLongPress,
}: SavedPostsListProps) {
  const openPostEngagement = useOpenPostEngagement();
  const renderItem = useCallback(
    ({ item }: { item: SavedPost }) => (
      toElement(VStack(Embed(<PostItem post={item} openPostEngagement={openPostEngagement} />)).onLongPress(() => onLongPress(item.id), '500'))
    ),
    [onLongPress, openPostEngagement],
  );

  return (
    // The saved list is the page: it owns the shared scroll while Saved is in
    // front, so the chrome follows it and reselecting Saved takes it back up.
    <VirtualList
      screen={{}}
      data={posts}
      keyExtractor={keyExtractor}
      getItemType={getItemType}
      renderItem={renderItem}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.5}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollbar="never"
      style={{ flex: 1 }}
      drawDistance={500}
    />
  );
}
