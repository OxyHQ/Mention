import { preloadTagField } from '@/components/common/tagFieldLoader';
import { FormSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { lazy, Suspense, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { FeedBuilder as FeedBuilderComponent } from './FeedBuilder';
import { toElement } from '@oxy.so/bloom-language/core';

// Both routes share one async boundary, so Metro does not move the editor into
// the startup bundle just because it is used by both create and edit. The tag
// field it draws is its own chunk, fetched alongside, so it is in by the first
// render.
const FeedBuilder = lazy(() =>
  Promise.all([import('./FeedBuilder'), preloadTagField()]).then(([module]) => ({
    default: module.FeedBuilder,
  })),
);

function BuilderLoading({ editing }: { editing: boolean }) {
  const { t } = useTranslation();
  return (
    <Screen
      header={
        <PageHeader
          title={editing ? t('feeds.builder.editTitle') : t('feeds.builder.createTitle')}
          backLabel={t('common.back', { defaultValue: 'Back' })}
        />
      }
    >
      {toElement(FormSkeleton())}
    </Screen>
  );
}

export default function LazyFeedBuilder(props: ComponentProps<typeof FeedBuilderComponent>) {
  return (
    <Suspense fallback={<BuilderLoading editing={Boolean(props.feedId)} />}>
      <FeedBuilder {...props} />
    </Suspense>
  );
}
