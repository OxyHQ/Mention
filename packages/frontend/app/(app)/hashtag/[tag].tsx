import { Screen } from '@oxy.so/bloom/screen';
import { useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useLocalSearchParams, usePathname } from '@/lib/navigation/router';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Text } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import Feed from '@/components/Feed/Feed';
import { TopicContextNotices } from '@/components/TopicContext/TopicContextNotices';
import { SEO } from '@/components/SEO';
import { WEB_BASE_URL } from '@/config';
import { matchesServerSEOPath, readServerSEO } from '@/lib/seoHandoff';
import { EntityFollowButton } from '@/components/EntityFollowButton.bloom';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import { toElement } from '@oxy.so/bloom-language/core';

const useTextStyles = createTokenStyles(() => ({
  title: { fontSize: 28, lineHeight: 32, fontWeight: '700', marginBottom: 4, flex: 1 },
}));

export default function HashtagScreen() {
  const textStyles = useTextStyles();
  const { tag } = useLocalSearchParams<{ tag: string }>();
  const { t } = useTranslation();

  const hashtag = tag?.replace(/^#/, '') || '';
  const displayTag = `#${hashtag}`;

  const filters = useMemo(() => ({ hashtag }), [hashtag]);

  // The server normalizes the tag (one canonical URL for every spelling)
  // and knows whether any listable post carries it; keep its answer.
  const pathname = usePathname();
  const [initialSEO] = useState(() =>
    Platform.OS === 'web' && typeof document !== 'undefined'
      ? readServerSEO(document, window.location.pathname)
      : undefined,
  );
  const server = initialSEO && matchesServerSEOPath(initialSEO, pathname) ? initialSEO : undefined;

  const listHeader = useMemo(
    () => (
      <View className="pb-2">
        <View className="flex-row items-center justify-between px-4">
          <Text style={textStyles.title}>{displayTag}</Text>
          {toElement(
            EntityFollowButton({
              entityType: 'hashtag',
              entityId: hashtag,
              label: 'Subscribe',
              followingLabel: 'Subscribed',
            }),
          )}
        </View>
        <TopicContextNotices surface="hashtag" hashtag={hashtag} className="px-4" />
      </View>
    ),
    [displayTag, hashtag, textStyles],
  );

  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader title={displayTag} backLabel={t('common.back', { defaultValue: 'Back' })} />
      }
    >
      <SEO
        title={
          server?.title ||
          t('seo.hashtag.title', { hashtag: displayTag, defaultValue: '{{hashtag}} - Mention' })
        }
        description={
          server?.description ||
          t('seo.hashtag.description', {
            hashtag: displayTag,
            defaultValue: 'Posts tagged with {{hashtag}} on Mention',
          })
        }
        url={
          server?.url ||
          `${WEB_BASE_URL.replace(/\/$/, '')}/hashtag/${encodeURIComponent(hashtag.replace(/^#/, '').trim().toLowerCase())}`
        }
        robots={server?.robots ?? (hashtag ? 'index,follow' : 'noindex,follow')}
        jsonLd={server?.jsonLd}
      />

      <Feed type="hashtag" filters={filters} listHeaderComponent={listHeader} />
    </Screen>
  );
}
