import { FlatList, Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { useAuth } from '@oxy.so/services/ui/client';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { coverImages } from './coverLibrary';

export default function HighlightImages({
  viewer,
  owner,
  choose,
}: {
  viewer: string;
  owner: AbortSignal;
  choose: (mediaId: string, url: string) => void;
}) {
  const { t } = useTranslation();
  const { oxyServices } = useAuth();
  const page = useInfiniteQuery({
    queryKey: viewerQueryKeys.storyCoverImages(viewer),
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => {
      const epoch = oxyServices.http.getSessionEpoch();
      return coverImages(
        oxyServices.assets,
        viewer,
        pageParam,
        () =>
          !signal.aborted &&
          !owner.aborted &&
          currentAccountId() === viewer &&
          oxyServices.http.getSessionEpoch() === epoch,
      );
    },
    getNextPageParam: (last) => last.next,
    gcTime: 0,
    retry: false,
  });
  const pictures = page.data?.pages.flatMap((part) => part.images) ?? [];
  const more = () => {
    if (page.hasNextPage && !page.isFetching) void page.fetchNextPage({ cancelRefetch: false });
  };
  return (
    <FlatList
      numColumns={3}
      data={pictures}
      keyExtractor={(file) => file.id}
      renderItem={({ item }) => (
        <Pressable
          accessibilityLabel={item.name || t('stories.highlight.coverUpload')}
          accessibilityRole="button"
          testID={`highlight-image-${item.id}`}
          onPress={() => {
            if (!owner.aborted && currentAccountId() === viewer) choose(item.id, item.url);
          }}
          style={{ width: '33.33%', aspectRatio: 1, padding: 2 }}
        >
          <Image
            source={{ uri: item.url }}
            contentFit="cover"
            cachePolicy="memory"
            style={{ flex: 1, borderRadius: 8 }}
          />
        </Pressable>
      )}
      ListEmptyComponent={
        !page.isFetching && !page.isError && !page.hasNextPage ? (
          <Text className="p-6 text-center text-muted-foreground">{t('search.noResults')}</Text>
        ) : undefined
      }
      ListFooterComponent={
        <View className="p-3">
          {page.isFetching ? (
            <Loading accessibilityLabel={t('common.loading')} />
          ) : page.isError ? (
            <Button onPress={page.isFetchNextPageError ? more : () => void page.refetch()}>
              {t('common.retry')}
            </Button>
          ) : page.hasNextPage ? (
            <Button onPress={more}>{t('common.loadMore')}</Button>
          ) : null}
        </View>
      }
    />
  );
}
