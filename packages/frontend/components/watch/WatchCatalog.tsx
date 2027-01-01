import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Dimensions, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { WatchShelf } from './WatchShelf';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { PageHeader } from '@oxy.so/bloom/page-header';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { WATCH_TABS } from '@mention/shared-types/film';
import { SEO } from '@/components/SEO';
import { useIsFocused, useRouter } from '@/lib/navigation/router';
import { useCanPost } from '@/hooks/useCanPost';
import { webUrl } from '@/utils/webUrl';
import { FilmCard } from './FilmArt';
import { sectionFilms, shelfFilms, watchSpotlights, watchVideoColumns } from './catalog';
import { watchTabPath, type BrowseTab } from './watchRoutes';
import { useWatchCatalog } from './watchData';
import { WatchSpotlight, spotlightHeight, glassColors } from './WatchSpotlight';
import { useWatchVideos, WatchVideoGrid, WatchVideoShelves, ResumeShelf } from './WatchVideos';

export default function WatchCatalog({ tab }: { tab: BrowseTab }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const canPost = useCanPost();
  const [width, setWidth] = useState(() => Dimensions.get('window').width);
  const latestWidth = useRef(width);
  // A player rotates the window above the catalog. Keep the existing cards
  // while covered and publish only the latest panel size when coming back.
  useLayoutEffect(() => {
    if (focused) setWidth(latestWidth.current);
  }, [focused]);
  const wide = width >= 620;
  const inset = wide ? 32 : 16;
  const titleColumns = wide ? watchVideoColumns(width) : width >= 390 ? 3 : 2;
  const titleWidth = Math.max(1, (width - 2 * inset - (titleColumns - 1) * 12) / titleColumns);
  const films = useWatchCatalog(tab !== 'videos');
  const titles = useMemo(() => watchSpotlights(films.data, tab), [films.data, tab]);
  const hasHero = titles.length > 0 || (tab !== 'videos' && films.isPending);
  const videos = useWatchVideos(tab, watchVideoColumns(width));
  const section = tab !== 'all' && tab !== 'videos' ? sectionFilms(films.data, tab) : undefined;
  const title = t(tab === 'all' ? 'watch.title' : `watch.tabs.${tab}`);
  return (
    <Screen
      active={focused}
      colorPreset="mono"
      scroll="auto"
      testID="watch-home-screen"
      style={{ backgroundColor: '#000' }}
      headerPlacement={hasHero ? 'overlay' : 'inset'}
      header={
        <PageHeader
          title={t('watch.title')}
          presentation="floating"
          tone={hasHero ? 'onImage' : 'default'}
          scrimColor="#000000"
          actions={
            canPost
              ? ({ compact }) => (
                  <Button
                    colors={glassColors}
                    leadingIcon={OxyAdd}
                    iconOnly={compact}
                    accessibilityLabel={t('videos.upload')}
                    onPress={() => router.push('/video-upload')}
                  >
                    {compact ? undefined : t('videos.upload')}
                  </Button>
                )
              : undefined
          }
        />
      }
      onLayout={({ nativeEvent: { layout } }) => {
        if (layout.width <= 0) return;
        latestWidth.current = layout.width;
        if (focused) setWidth(layout.width);
      }}
    >
      <SEO
        title={title}
        description={t(`watch.intro.${tab}`)}
        image={webUrl('/watch-og.png')}
        url={webUrl(watchTabPath(tab))}
        robots="index,follow"
      />
      <ScreenScrollView onEndReached={videos.onEndReached} onEndReachedThreshold={0.6}>
        <View className="w-full min-w-0 bg-black pb-8">
          {titles.length ? (
            <WatchSpotlight key={titles[0].id} titles={titles} seed={user?.id} width={width} />
          ) : hasHero ? (
            <Skeleton.Region testID="watch-spotlight-skeleton">
              <Skeleton.Box width="100%" height={spotlightHeight(width)} />
            </Skeleton.Region>
          ) : null}
          <View style={{ paddingHorizontal: wide ? 24 : 8 }}>
            <Tabs
              value={tab}
              variant="pill"
              label={t('watch.title')}
              pressOpenTab="reselect"
              onValueChange={(value) => {
                const target = WATCH_TABS.find((item) => item === value);
                if (target && target !== tab) router.push(watchTabPath(target));
              }}
            >
              {WATCH_TABS.map((item) => (
                <TabsTrigger key={item} value={item} label={t(`watch.tabs.${item}`)} />
              ))}
            </Tabs>
          </View>
          <View className="w-full min-w-0 gap-6 pt-4">
            {tab !== 'videos' && films.isError && (
              <View className="items-center gap-2">
                <Text className="text-muted-foreground">{t('videos.load_failed')}</Text>
                <Button appearance="outline" onPress={() => void films.refetch()}>
                  {t('common.retry')}
                </Button>
              </View>
            )}
            {tab === 'all' && (
              <>
                <ResumeShelf inset={inset} wide={wide} />
                {films.data?.sections?.map(({ category, films: items }) => (
                  <WatchShelf
                    key={category}
                    title={t(
                      category === 'kids' ? 'watch.sections.kids' : `watch.tabs.${category}`,
                    )}
                    width={wide ? 300 : 156}
                    inset={inset}
                    action={
                      category === 'kids' ? undefined : (
                        <Button
                          appearance="plain"
                          size="sm"
                          onPress={() => router.push(watchTabPath(category))}
                        >
                          {t('watch.seeAll')}
                        </Button>
                      )
                    }
                  >
                    {shelfFilms(items, films.data?.featured?.id).map((film) => (
                      <FilmCard key={film.id} film={film} portrait={!wide} seed={user?.id} />
                    ))}
                  </WatchShelf>
                ))}
                <WatchVideoShelves inset={inset} wide={wide} />
                <Text
                  accessibilityRole="header"
                  style={{ paddingHorizontal: inset }}
                  className="text-xl font-bold text-white"
                >
                  {t('watch.tabs.videos')}
                </Text>
              </>
            )}
            {section && (
              <View className="flex-row flex-wrap gap-3" style={{ paddingHorizontal: inset }}>
                {section.map((film) => (
                  <View key={film.id} style={{ width: titleWidth }}>
                    <FilmCard film={film} portrait={!wide} seed={user?.id} />
                  </View>
                ))}
                {!section.length && !films.isError && !films.isPending && (
                  <Text className="text-muted-foreground">
                    {t(tab === 'series' ? 'watch.emptySeries' : 'watch.empty')}
                  </Text>
                )}
              </View>
            )}
            {videos.enabled && (
              <WatchVideoGrid videos={videos} inset={inset} showTopics={tab === 'videos'} />
            )}
          </View>
        </View>
      </ScreenScrollView>
    </Screen>
  );
}
