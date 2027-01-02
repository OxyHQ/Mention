import { Shelf } from '@oxy.so/bloom/media-shelf';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

/** Dedicated catalogs keep their routes. A collection local to this page expands in place. */
export function WatchShelf({
  title,
  inset,
  width,
  mediaAspectRatio = 16 / 9,
  onShowAll,
  children,
}: {
  title: string;
  inset: number;
  width: number;
  mediaAspectRatio?: number;
  onShowAll?: () => void;
  children: ReactElement[];
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (!children.length) return null;
  const toggle = () => setExpanded((value) => !value);
  return (
    <Shelf
      title={title}
      onShowAll={onShowAll ?? (children.length > 1 || expanded ? toggle : undefined)}
      showAllLabel={t(expanded ? 'common.showLess' : 'watch.seeAll')}
      layout={expanded ? 'grid' : 'row'}
      itemWidth={width}
      mediaAspectRatio={mediaAspectRatio}
      minItemWidth={width}
      rows={children.length}
      contentInset={inset}
      gap={12}
      style={{ paddingHorizontal: inset }}
    >
      {children}
    </Shelf>
  );
}
