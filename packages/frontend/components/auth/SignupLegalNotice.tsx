import { useTranslation } from 'react-i18next';
import { Platform, Text as InlineText } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { MENTION_PRIVACY_URL, MENTION_TERMS_URL } from '@/constants/legal';
import { openExternalLink } from '@/utils/openExternalLink';

/** The translator controls word order. Nested links inherit the caption's font and colour. */
export function SignupLegalNotice() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const notice = t('auth.signup.legalNotice', { terms: '{terms}', privacy: '{privacy}' });

  return (
    <Text variant="caption-1-regular" style={{ textAlign: 'center', color: colors.textSecondary }}>
      {notice.split(/(\{terms\}|\{privacy\})/g).map((part) => {
        if (part !== '{terms}' && part !== '{privacy}') return part;
        const terms = part === '{terms}';
        const url = terms ? MENTION_TERMS_URL : MENTION_PRIVACY_URL;
        const link =
          Platform.OS === 'web'
            ? { href: url, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } }
            : { onPress: () => void openExternalLink(url) };
        return (
          <InlineText
            key={part}
            accessibilityRole="link"
            {...link}
            style={{ textDecorationLine: 'underline' }}
          >
            {terms ? t('common.legal.terms') : t('common.legal.privacy')}
          </InlineText>
        );
      })}
    </Text>
  );
}
