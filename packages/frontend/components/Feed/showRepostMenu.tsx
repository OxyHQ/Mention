import { RiRepeat2Line } from '@oxy.so/bloom/icons/RiRepeat2Line';
import { RiDoubleQuotesL } from '@oxy.so/bloom/icons/RiDoubleQuotesL';
import { showActionMenu } from '@/components/common/ActionMenu.bloom';
import i18n from '@/lib/i18n';

/** The repost menu, in the app's language when it opens (`@/lib/i18n`, read at call time). */
export function showRepostMenu({
  isBoosted: isReposted,
  quotesDisabled,
  onRepost,
  onQuote,
}: {
  isBoosted: boolean;
  quotesDisabled: boolean;
  onRepost: () => void;
  onQuote: () => void;
}) {
  showActionMenu({
    label: i18n.t('post.repostOptions', 'Repost options'),
    groups: [
      [
        {
          label: isReposted
            ? i18n.t('post.undoRepost', 'Undo repost')
            : i18n.t('post.repost', 'Repost'),
          icon: <RiRepeat2Line width={20} height={20} />,
          onPress: onRepost,
        },
        ...(!quotesDisabled
          ? [
              {
                label: i18n.t('post.quote', 'Quote'),
                icon: <RiDoubleQuotesL width={20} height={20} />,
                onPress: onQuote,
              },
            ]
          : []),
      ],
    ],
  });
}
