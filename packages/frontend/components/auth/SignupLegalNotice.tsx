import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { MENTION_PRIVACY_URL, MENTION_TERMS_URL } from '@/constants/mentionLegal';
import { Link } from '@/lib/navigation/router';

export function SignupLegalNotice() {
  const { t } = useTranslation();
  const caption = t('auth.signup.legalNotice', { terms: '<terms>', privacy: '<privacy>' });

  return (
    <Text className="text-xs text-center text-muted-foreground">
      {caption.split(/(<terms>|<privacy>)/).map((part) => {
        if (part !== '<terms>' && part !== '<privacy>') return part;
        const terms = part === '<terms>';
        return (
          <Link
            key={part}
            href={terms ? MENTION_TERMS_URL : MENTION_PRIVACY_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ textDecorationLine: 'underline' }}
          >
            {terms ? t('common.legal.terms') : t('common.legal.privacy')}
          </Link>
        );
      })}
    </Text>
  );
}
