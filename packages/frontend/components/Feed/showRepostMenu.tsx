import type { TFunction } from 'i18next';
import { OxyRepost } from '@oxy.so/bloom/icons/OxyRepost';
import { RiDoubleQuotesL } from '@oxy.so/bloom/icons/RiDoubleQuotesL';
import { showActionMenu } from '@/components/common/ActionMenu';

export function showRepostMenu({
  isBoosted: isReposted,
  quotesDisabled,
  t,
  onRepost,
  onQuote,
}: {
  isBoosted: boolean;
  quotesDisabled: boolean;
  t: TFunction;
  onRepost: () => void;
  onQuote: () => void;
}) {
  showActionMenu({
    label: t('post.repostOptions', 'Repost options'),
    groups: [
      [
        {
          label: isReposted ? t('post.undoRepost', 'Undo repost') : t('post.repost', 'Repost'),
          icon: <OxyRepost width={20} height={20} />,
          onPress: onRepost,
        },
        ...(!quotesDisabled
          ? [
              {
                label: t('post.quote', 'Quote'),
                icon: <RiDoubleQuotesL width={20} height={20} />,
                onPress: onQuote,
              },
            ]
          : []),
      ],
    ],
  });
}
