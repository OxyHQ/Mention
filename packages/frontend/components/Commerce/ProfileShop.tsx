import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { VirtualList } from '@oxy.so/bloom/list';
import { useContainerWidth } from '@oxy.so/bloom/hooks';
import { nextUnvisitedCursor } from '@oxy.so/utils/paging';
import type { CommerceReference } from '@mention/shared-types/commerce';
import { Dimensions, Linking, Text, View } from 'react-native';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import { isNotFoundError } from '@/utils/apiError';
import {
  FeaturedCollectionObserver,
  type FeaturedCollectionSnapshot,
} from './FeaturedCollectionObserver';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Search } from '@oxy.so/bloom/search';
import { Switch } from '@oxy.so/bloom/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '@oxy.so/bloom/select';
import type { MercariaProductSort } from '@mercaria.co/sdk';
import { useAuth } from '@oxy.so/services/ui/client';
import { commerceService } from '@/services/commerceService';
import { useCommerceStorefront } from '@/hooks/useCommerceStorefront';
import { commerceReferenceKey } from '@/utils/commerceReferences';
import { CommerceCard } from '@/components/Post/Attachments/CommerceCard';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { toElement } from '@oxy.so/bloom-language/core';

type ShopRow =
  | { kind: 'content'; key: string; element: ReactElement }
  | { kind: 'card'; key: string; referenceId: string };
export interface ProfileShopProps {
  accountId: string;
  listContentHeaderComponent?: ReactElement | null;
  listStickyHeaderComponent?: ReactElement | null;
}
export function ProfileShop({
  accountId,
  listContentHeaderComponent,
  listStickyHeaderComponent,
}: ProfileShopProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const store = useCommerceStorefront(accountId);
  const visible = useScreenVisible();
  const storeId = store.data?.state === 'available' ? store.data.ref.id : null;
  const [shelves, setShelves] = useState<Record<string, FeaturedCollectionSnapshot>>({});
  const onShelfChange = useCallback(
    (identity: string, snapshot: FeaturedCollectionSnapshot | undefined) => {
      setShelves((current) => {
        if (current[identity] === snapshot) return current;
        const next = { ...current };
        if (snapshot) next[identity] = snapshot;
        else delete next[identity];
        return next;
      });
    },
    [],
  );
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<MercariaProductSort>('newest');
  const [inStock, setInStock] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(searchText.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchText]);
  // Mercaria rejects relevance without a query. Clearing search must also
  // restore a valid ordering and start pagination from the first page.
  const effectiveSort = sort === 'relevance' && !query ? 'newest' : sort;
  const sorts: { value: MercariaProductSort; label: string }[] = [
    ...(query ? [{ value: 'relevance' as const, label: t('commerce.sortRelevance') }] : []),
    { value: 'newest', label: t('commerce.sortNewest') },
    { value: 'price_asc', label: t('commerce.sortPriceAsc') },
    { value: 'price_desc', label: t('commerce.sortPriceDesc') },
  ];
  const available = store.isSuccess && store.data.state === 'available';
  const showCuration = !query && effectiveSort === 'newest' && !inStock;
  const featured = useQuery({
    queryKey: viewerQueryKeys.commerceCatalog(user?.id, accountId, storeId, 'featured-collections'),
    queryFn: ({ signal }) => commerceService.featuredCollections(accountId, signal),
    enabled: available && visible && showCuration,
    staleTime: 30_000,
    refetchInterval: visible && showCuration ? 30_000 : false,
    retry: false,
  });
  // A failed refresh must not keep withdrawn, stale shelves purchasable.
  const selectedCollections =
    available && showCuration && featured.isSuccess ? featured.data.items : [];
  const products = useInfiniteQuery({
    queryKey: viewerQueryKeys.commerceCatalog(
      user?.id,
      accountId,
      store.data?.state === 'available' ? store.data.ref.id : null,
      'products',
      { query, sort: effectiveSort, inStock },
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      commerceService.storeProducts(
        accountId,
        {
          cursor: pageParam,
          query: query || undefined,
          sort: effectiveSort,
          inStock: inStock || undefined,
        },
        signal,
      ),
    getNextPageParam: (page, _pages, _pageParam, pageParams) =>
      nextUnvisitedCursor(page.nextCursor, pageParams),
    enabled: available,
    staleTime: 30_000,
  });
  const collections = useInfiniteQuery({
    queryKey: viewerQueryKeys.commerceCatalog(
      user?.id,
      accountId,
      store.data?.state === 'available' ? store.data.ref.id : null,
      'collections',
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => commerceService.storeCollections(accountId, pageParam),
    getNextPageParam: (page, _pages, _pageParam, pageParams) =>
      nextUnvisitedCursor(page.nextCursor, pageParams),
    enabled: available && showCuration,
    staleTime: 30_000,
  });
  useEffect(() => {
    if (available) void commerceService.recordMetric('stores', accountId, 'open').catch(() => {});
  }, [accountId, available]);
  const { width, onLayout } = useContainerWidth();
  const columns = Math.max(
    1,
    Math.min(3, Math.floor((width ?? Dimensions.get('window').width) / 240)),
  );
  const rows: ShopRow[] = [];
  if (listContentHeaderComponent)
    rows.push({ kind: 'content', key: 'profile-summary', element: listContentHeaderComponent });
  if (listStickyHeaderComponent)
    rows.push({ kind: 'content', key: 'profile-tabs', element: listStickyHeaderComponent });
  const append = (key: string, element: ReactElement) =>
    rows.push({ kind: 'content', key, element });
  const appendCards = (refs: CommerceReference[], prefix = '') => {
    const seen = new Set<string>();
    for (const ref of refs) {
      const key = commerceReferenceKey(ref);
      if (!seen.has(key)) {
        seen.add(key);
        rows.push({ kind: 'card', key: prefix + key, referenceId: key });
      }
    }
  };
  if (store.isPending) append('loading', <ListSkeleton />);
  else if (!available || store.data?.state !== 'available')
    append(
      'unavailable',
      toElement(EmptyState({ illustration: 'unavailable', title: t('commerce.shopUnavailable') })),
    );
  else {
    const currentStore = store.data.store;
    append(
      'store',
      <View className="p-4 gap-3">
        <Text className="text-foreground text-xl font-bold">{currentStore.name}</Text>
        {currentStore.description ? (
          <Text className="text-muted-foreground">{currentStore.description}</Text>
        ) : null}
        <Button
          onPress={() => {
            void commerceService.recordMetric('stores', accountId, 'handoff').catch(() => {});
            void Linking.openURL(currentStore.url);
          }}
        >
          {t('commerce.visitStore')}
        </Button>
      </View>,
    );
    append(
      'product-controls',
      <View className="px-4 py-2 gap-3">
        <Search
          label={t('commerce.searchProducts')}
          value={searchText}
          onChangeText={setSearchText}
          onClearText={() => setSearchText('')}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={200}
        />
        <Select
          value={effectiveSort}
          onValueChange={(value) => {
            const selected = sorts.find((option) => option.value === value);
            if (selected) setSort(selected.value);
          }}
        >
          <SelectTrigger label={t('commerce.sortProducts')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            items={sorts}
            renderItem={(option) => (
              <SelectItem value={option.value} label={option.label}>
                <SelectItemText>{option.label}</SelectItemText>
              </SelectItem>
            )}
          />
        </Select>
        <View className="flex-row items-center justify-between gap-3">
          <Text className="text-foreground flex-1">{t('commerce.inStockOnly')}</Text>
          <Switch
            accessibilityLabel={t('commerce.inStockOnly')}
            checked={inStock}
            onCheckedChange={setInStock}
          />
        </View>
      </View>,
    );
    if (showCuration && featured.isError)
      append(
        'featured-error',
        toElement(
          EmptyState({ illustration: 'unavailable', title: t('commerce.catalogUnavailable') }),
        ),
      );
    if (selectedCollections.length)
      append(
        'featured-heading',
        <Text
          accessibilityRole="header"
          className="px-4 py-2 text-foreground text-lg font-semibold"
        >
          {t('commerce.featuredCollections')}
        </Text>,
      );
    for (const collection of selectedCollections) {
      // Never render a previous viewer/store snapshot while effects catch up.
      const identity = JSON.stringify(
        viewerQueryKeys.commerceFeaturedProducts(
          user?.id,
          accountId,
          store.data.ref.id,
          collection.ref.id,
        ),
      );
      const shelf = shelves[identity];
      if (shelf?.isError && isNotFoundError(shelf.error)) continue;
      append(
        `featured-${collection.ref.id}-heading`,
        <Text
          accessibilityRole="header"
          className="px-4 py-2 text-foreground text-lg font-semibold"
        >
          {collection.title}
        </Text>,
      );
      if (!shelf || shelf.isPending)
        append(`featured-${collection.ref.id}-loading`, <ListSkeleton />);
      else if (shelf.isError)
        append(
          `featured-${collection.ref.id}-error`,
          toElement(
            EmptyState({ illustration: 'unavailable', title: t('commerce.catalogUnavailable') }),
          ),
        );
      else {
        const refs = shelf.data?.pages.flatMap((page) => page.items.map((item) => item.ref)) ?? [];
        if (refs.length) appendCards(refs, `featured-${collection.ref.id}-`);
        else
          append(
            `featured-${collection.ref.id}-empty`,
            toElement(
              EmptyState({
                illustration: 'commerce',
                title: t('commerce.empty'),
                subtitle: t('emptyStates.shopShelf'),
              }),
            ),
          );
        if (shelf.hasNextPage)
          append(
            `featured-${collection.ref.id}-more`,
            <Button
              accessibilityLabel={t('commerce.moreCollectionProducts', { title: collection.title })}
              disabled={shelf.isFetchingNextPage}
              onPress={() => void shelf.fetchNextPage()}
            >
              {t('commerce.more')}
            </Button>,
          );
      }
    }
    append(
      'products-heading',
      <Text accessibilityRole="header" className="px-4 py-2 text-foreground text-lg font-semibold">
        {t('commerce.products')}
      </Text>,
    );
    const productRefs =
      products.data?.pages.flatMap((page) => page.items.map((item) => item.ref)) ?? [];
    if (products.isPending) append('products-loading', <ListSkeleton />);
    else if (products.isError)
      append(
        'products-error',
        toElement(
          EmptyState({ illustration: 'unavailable', title: t('commerce.catalogUnavailable') }),
        ),
      );
    else if (!productRefs.length)
      append(
        'products-empty',
        toElement(
          EmptyState({
            illustration: showCuration ? 'commerce' : 'search',
            title: t('commerce.empty'),
            subtitle: t(showCuration ? 'emptyStates.shopProducts' : 'emptyStates.shopSearch'),
          }),
        ),
      );
    else appendCards(productRefs);
    if (products.hasNextPage)
      append(
        'products-more',
        <Button
          disabled={products.isFetchingNextPage}
          onPress={() => void products.fetchNextPage()}
        >
          {t('commerce.more')}
        </Button>,
      );
    if (showCuration) {
      append(
        'collections-heading',
        <Text
          accessibilityRole="header"
          className="px-4 py-2 text-foreground text-lg font-semibold"
        >
          {t('commerce.collections')}
        </Text>,
      );
      const collectionRefs =
        collections.data?.pages.flatMap((page) => page.items.map((item) => item.ref)) ?? [];
      if (collections.isPending) append('collections-loading', <ListSkeleton />);
      else if (collections.isError)
        append(
          'collections-error',
          toElement(
            EmptyState({ illustration: 'unavailable', title: t('commerce.catalogUnavailable') }),
          ),
        );
      else if (!collectionRefs.length)
        append(
          'collections-empty',
          toElement(
            EmptyState({
              illustration: 'collections',
              title: t('commerce.empty'),
              subtitle: t('emptyStates.shopCollections'),
            }),
          ),
        );
      else appendCards(collectionRefs);
      if (collections.hasNextPage)
        append(
          'collections-more',
          <Button
            disabled={collections.isFetchingNextPage}
            onPress={() => void collections.fetchNextPage()}
          >
            {t('commerce.more')}
          </Button>,
        );
    }
  }
  const renderRow = useCallback(
    ({ item }: { item: ShopRow }) =>
      item.kind === 'content' ? (
        item.element
      ) : (
        <View className="p-1.5">
          <CommerceCard referenceId={item.referenceId} />
        </View>
      ),
    [],
  );
  const span = useCallback(
    (layout: { span?: number }, item: ShopRow) => {
      if (item.kind === 'content') layout.span = columns;
    },
    [columns],
  );
  return (
    <View onLayout={onLayout} style={{ flex: 1, minHeight: 0 }} testID="commerce-shop">
      {storeId
        ? selectedCollections.map((collection) => (
            <FeaturedCollectionObserver
              key={JSON.stringify(
                viewerQueryKeys.commerceFeaturedProducts(
                  user?.id,
                  accountId,
                  storeId,
                  collection.ref.id,
                ),
              )}
              viewerId={user?.id}
              accountId={accountId}
              storeId={storeId}
              collectionId={collection.ref.id}
              onChange={onShelfChange}
            />
          ))
        : null}
      <VirtualList
        key="catalog-grid"
        screen={{}}
        data={rows}
        keyExtractor={(item) => item.key}
        renderItem={renderRow}
        getItemType={(item) => item.kind}
        numColumns={columns}
        overrideItemLayout={span}
        stickyHeaderIndices={
          listStickyHeaderComponent ? [listContentHeaderComponent ? 1 : 0] : undefined
        }
        estimatedItemSize={272}
        overscan={2}
        maxItemsInRecyclePool={24}
        drawDistance={544}
        scrollbar="never"
      />
    </View>
  );
}
