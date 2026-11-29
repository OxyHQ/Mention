import { RiRepeat2Line } from '@oxy.so/bloom/icons/RiRepeat2Line';
import { RiDoubleQuotesL } from '@oxy.so/bloom/icons/RiDoubleQuotesL';
import { showActionMenu } from '@/components/common/ActionMenu';
import i18n from '@/lib/i18n';

import { Icon, toElement } from '@oxy.so/bloom-language';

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
          icon: toElement(Icon(RiRepeat2Line).size('md').foreground('primary')),
          onPress: onRepost,
        },
        ...(!quotesDisabled
          ? [
              {
                label: i18n.t('post.quote', 'Quote'),
                icon: toElement(Icon(RiDoubleQuotesL).size('md').foreground('primary')),
                onPress: onQuote,
              },
            ]
          : []),
      ],
    ],
  });
}
