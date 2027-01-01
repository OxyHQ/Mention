import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Card } from '@oxy.so/bloom/card';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { MEDIA_VARIANT_AVATAR, type PostUser } from '@mention/shared-types/post';
import {
  STORY_CARD_MIN_SCALE,
  STORY_CARD_MAX_SCALE,
  type StoryCardPlacement,
  type StorySharedPost,
} from '@mention/shared-types/story';
import { clipAddress } from '@/lib/clipsDestination';
import { formatDuration } from '@/utils/formatDuration';
import type { StoryLink } from './storyLink';

const frameAspect = 9 / 16;
const authorClearance = 0.11;

function placement(post: StorySharedPost, card?: StoryCardPlacement) {
  const media = post.media;
  const aspect =
    media?.aspectRatio ?? (media?.width && media.height ? media.width / media.height : frameAspect);
  const aspectRatio = media?.url ? Math.max(frameAspect, Math.min(1, aspect)) : 4 / 5;
  const width = Math.min(STORY_CARD_MAX_SCALE, Math.max(STORY_CARD_MIN_SCALE, card?.scale ?? 0.8));
  const height = (width * frameAspect) / aspectRatio;
  // The API stores a centre in frame coordinates. Leave room for the viewer's author row.
  const left = Math.min(1 - width, Math.max(0, (card?.x ?? 0.5) - width / 2));
  const top = Math.min(1 - height, Math.max(authorClearance, (card?.y ?? 0.5) - height / 2));
  return {
    width: `${width * 100}%`,
    left: `${left * 100}%`,
    top: `${top * 100}%`,
    aspectRatio,
    transform: [{ rotate: `${card?.rotation ?? 0}deg` }],
  } as const;
}

export function storyProfile(user: PostUser) {
  const handle = getNormalizedUserHandle(user);
  const name = handle ? `@${handle}` : user.name?.displayName || user.id;
  const link: StoryLink | undefined =
    handle && !/[\s/\\?#%]/.test(handle) ? { href: `/@${handle}` } : undefined;
  return { name, link };
}

/** The hydrated post is already scoped to this reader. Never look it up again by id. */
export function StorySharedCard({
  post,
  card,
  open,
  children,
}: {
  post: StorySharedPost;
  card?: StoryCardPlacement;
  open?: (target: StoryLink) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (!post.available || post.media?.withheld) return null;
  const video = post.media?.type === 'video' && !!post.media.url;
  const author = post.user && storyProfile(post.user);
  const authorLink = author?.link;
  const duration = video && post.media?.durationSec;
  const canOpen = open && post.id && post.id !== '.' && post.id !== '..';
  return (
    <View style={[styles.position, placement(post, card)]} testID="story-shared-card">
      <Card appearance="plain" clipContent style={styles.card} contentStyle={styles.fill}>
        <View pointerEvents="none" style={styles.fill}>
          {children}
        </View>
        {canOpen ? (
          <Pressable
            testID="story-shared-open"
            accessibilityRole="link"
            accessibilityLabel={video ? t('videos.openClips') : t('stories.viewPost')}
            style={StyleSheet.absoluteFill}
            onPress={() =>
              open({ href: video ? clipAddress(post.id) : `/p/${encodeURIComponent(post.id)}` })
            }
          />
        ) : null}
        <View pointerEvents="box-none" style={styles.head}>
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.72)', 'transparent']}
            style={StyleSheet.absoluteFill}
          />
          {author && (
            <Pressable
              testID="story-shared-author"
              disabled={!open || !authorLink}
              accessibilityRole={open && authorLink ? 'link' : 'text'}
              accessibilityLabel={author.name}
              onPress={open && authorLink ? () => open(authorLink) : undefined}
              style={styles.author}
            >
              <Avatar account={post.user} size={24} variant={MEDIA_VARIANT_AVATAR} />
              <Text numberOfLines={1} style={styles.name}>
                {author.name}
              </Text>
            </Pressable>
          )}
          {duration ? (
            <Text pointerEvents="none" style={styles.name}>
              {formatDuration(duration)}
            </Text>
          ) : null}
        </View>
      </Card>
    </View>
  );
}

export function SharedBackdrop({ uri }: { uri?: string }) {
  return uri ? (
    <Image
      source={{ uri }}
      cachePolicy="memory"
      blurRadius={30}
      contentFit="cover"
      accessible={false}
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, styles.backdrop]}
    />
  ) : null;
}

const styles = StyleSheet.create({
  position: { position: 'absolute' },
  card: { flex: 1, backgroundColor: 'black' },
  fill: { flex: 1 },
  head: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  author: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minHeight: 44 },
  name: {
    flexShrink: 1,
    color: 'white',
    fontSize: 14,
    fontWeight: '600',
    textShadowColor: 'black',
    textShadowRadius: 3,
  },
  backdrop: { opacity: 0.6 },
});
