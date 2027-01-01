import { Button } from '@oxy.so/bloom/button';
import { Dialog, useDialogContext } from '@oxy.so/bloom/dialog';
import { useCssSafeAreaInsets, useWindowBreakpoint } from '@oxy.so/bloom/hooks';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { ScrollArea } from '@oxy.so/bloom/layout';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { logger } from '@oxy.so/core/logger';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinkifiedText } from '@/components/common/LinkifiedText';
import { DetailSkeleton } from '@/components/loading/ContentSkeleton';
import { articleService } from '@/services/articleService';

interface Article {
  title?: string;
  body?: string;
}

interface PostArticleModalProps extends Article {
  visible: boolean;
  articleId?: string;
  onClose: () => void;
}

const READER_WIDTH = 760;

function ArticleText({ title, body, failed }: Article & { failed?: boolean }) {
  const { t } = useTranslation();
  const content = body?.trim();
  return (
    <View style={styles.article}>
      <LinkifiedText
        text={
          title?.trim() || t('post.articleSheet.untitled', { defaultValue: 'Untitled article' })
        }
        style={styles.title}
        className="text-foreground"
      />
      {content ? (
        <LinkifiedText text={content} style={styles.body} className="text-muted-foreground" />
      ) : failed ? (
        <Text accessibilityRole="alert" style={styles.placeholder} className="text-destructive">
          {t('post.articleSheet.loadError', { defaultValue: 'Failed to load article.' })}
        </Text>
      ) : (
        <Text style={styles.placeholder} className="text-muted-foreground">
          {t('post.articleSheet.emptyBody', { defaultValue: 'No content provided.' })}
        </Text>
      )}
    </View>
  );
}

function FetchedArticle({ id, title }: { id: string; title?: string }) {
  const [article, setArticle] = useState<Article | null>();

  useEffect(() => {
    let active = true;
    articleService
      .getArticle(id)
      .then((result) => {
        if (active) setArticle(result);
      })
      .catch(() => {
        if (!active) return;
        logger.error('Failed to load article content');
        setArticle(null);
      });

    return () => {
      active = false;
    };
  }, [id]);

  if (article === undefined) return <DetailSkeleton />;
  return (
    <ArticleText title={article?.title || title} body={article?.body} failed={article === null} />
  );
}

function ArticleReader({
  fullscreen,
  label,
  articleId,
  title,
  body,
}: Pick<PostArticleModalProps, 'articleId' | 'title' | 'body'> & {
  fullscreen: boolean;
  label: string;
}) {
  const { t } = useTranslation();
  const { close } = useDialogContext();
  // Read the window insets inside the dialog. The feed panel can have consumed them already.
  const insets = useCssSafeAreaInsets(useSafeAreaInsets());

  return (
    <View
      style={[
        styles.viewport,
        fullscreen && {
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <PageHeader
        title={label}
        titleAlign="center"
        safeArea={fullscreen}
        onBack={null}
        actions={
          <Button
            appearance="subtle"
            tone="neutral"
            iconOnly
            leadingIcon={OxyClose}
            accessibilityLabel={t('common.close', { defaultValue: 'Close' })}
            onPress={() => close()}
          />
        }
      />
      <ScrollArea key={articleId} style={styles.viewport}>
        {articleId && !body ? (
          <FetchedArticle id={articleId} title={title} />
        ) : (
          <ArticleText title={title} body={body} />
        )}
      </ScrollArea>
    </View>
  );
}

function PostArticleModal({ visible, articleId, title, body, onClose }: PostArticleModalProps) {
  const { t } = useTranslation();
  const breakpoint = useWindowBreakpoint();
  if (!visible) return null;
  const fullscreen = Platform.OS !== 'web' || breakpoint === 'base' || breakpoint === 'sm';
  const label = t('post.articleSheet.title', { defaultValue: 'Article' });

  // The post mounts the reader on demand. Let Bloom own Back, Escape, focus and the exit
  // before onClose unmounts it, including when the viewport changes during a read.
  return (
    <Dialog
      startOpen
      onClose={onClose}
      label={label}
      material="flat"
      presentation={fullscreen ? 'fullscreen' : 'default'}
      placement="center"
      maxWidth={READER_WIDTH}
      style={fullscreen ? undefined : styles.card}
      scrollable={false}
      contentPadding={0}
    >
      <ArticleReader
        fullscreen={fullscreen}
        label={label}
        articleId={articleId}
        title={title}
        body={body}
      />
    </Dialog>
  );
}

export default memo(PostArticleModal);

const styles = StyleSheet.create({
  card: { height: '90%' },
  viewport: { flex: 1, minHeight: 0 },
  article: {
    maxWidth: READER_WIDTH,
    width: '100%',
    alignSelf: 'center',
    gap: 16,
    padding: 20,
    paddingBottom: 40,
  },
  title: { fontSize: 24, fontWeight: '700', lineHeight: 30 },
  body: { fontSize: 15, lineHeight: 22 },
  placeholder: { fontSize: 14, fontStyle: 'italic' },
});
