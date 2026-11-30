import { useTranslation } from 'react-i18next';
import { Text, VStack, toElement } from '@oxy.so/bloom-language';
import { Admonition as LAdmonition } from '@oxy.so/bloom-language/containers';

/**
 * Tells an author their post was restricted. Only people who may still read a
 * restricted post receive it, so its status is the whole condition.
 */
export function RestrictedPostNotice({ status }: { status: string | undefined }) {
  const { t } = useTranslation();
  if (status !== 'restricted') return null;
  return toElement(VStack(LAdmonition(Text(t('post.restrictedNotice'))).style('warning')).padding('horizontal', 'lg').padding('top', 'md').padding('bottom', 'xs').testID('restricted-post-notice'));
}
