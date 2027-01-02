import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Admonition } from '@oxy.so/bloom/admonition';
import { Button } from '@oxy.so/bloom/button';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import type { TipSettings } from '@mention/shared-types/tips';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

interface Props {
  userId: string;
  settings: TipSettings;
}

/**
 * The creator's own wallet, on their own device: back its recovery phrase up, or restore it on a new device.
 * Shown only for the dedicated wallet Mention's device made for an account with no Oxy identity key. The phrase is
 * read from secure storage only when asked for, shown here and nowhere else, and never sent or logged; the code
 * that touches it is loaded lazily, when this panel is used.
 */
export function TipWalletPanel({ userId, settings }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [phrase, setPhrase] = useState<string | null>(null);
  const [restoreText, setRestoreText] = useState('');
  // Whether THIS device holds a registered tip wallet, whatever the account's wallet is now: what it received stays
  // backed up and restorable after the account later links an Oxy identity key.
  const [holds, setHolds] = useState<boolean | null>(null);
  const registeredKey = settings.registeredWalletKey;

  useEffect(() => {
    let live = true;
    void import('./wallet/restoreTipWallet')
      .then(({ holdsRegisteredTipWallet }) => holdsRegisteredTipWallet(userId))
      .then((result) => live && setHolds(result))
      .catch(() => live && setHolds(false));
    return () => {
      live = false;
    };
  }, [userId]);

  const reveal = async () => {
    try {
      const { revealRegisteredTipWalletPhrase } = await import('./wallet/restoreTipWallet');
      setPhrase(await revealRegisteredTipWalletPhrase(userId));
    } catch {
      setPhrase(null);
    }
  };

  const restore = async () => {
    if (!registeredKey) return;
    try {
      const { restoreTipWallet } = await import('./wallet/restoreTipWallet');
      const outcome = await restoreTipWallet(userId, restoreText, registeredKey);
      if (outcome === 'restored') {
        setRestoreText('');
        setHolds(true);
        toast(t('tips.settings.restore.done'), { type: 'success' });
        await queryClient.invalidateQueries({ queryKey: viewerQueryKeys.tipSettings(userId) });
        return;
      }
      toast(t(`tips.settings.restore.${outcome}`), { type: 'error' });
    } catch {
      toast(t('tips.errors.generic'), { type: 'error' });
    }
  };

  if (holds === null) return null;

  if (!holds) {
    // Restoring needs the registered public key to check the phrase against.
    if (settings.walletSource !== 'registered' || !registeredKey) return null;
    return (
      <View className="gap-3">
        <Admonition type="info">{t('tips.settings.wallet.restore')}</Admonition>
        <TextFieldInput
          label={t('tips.settings.restore.title')}
          value={restoreText}
          onChangeText={setRestoreText}
          placeholder={t('tips.settings.restore.placeholder')}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        <Button disabled={restoreText.trim().length === 0} onPress={() => void restore()}>
          {t('tips.settings.restore.action')}
        </Button>
      </View>
    );
  }

  return (
    <View className="gap-3">
      <GroupedSection>
        <GroupedSectionItem
          wrapControl
          title={t('tips.settings.backup.title')}
          description={t('tips.settings.backup.description')}
          rightElement={
            <Button
              size="sm"
              appearance="outline"
              tone="neutral"
              onPress={() => (phrase ? setPhrase(null) : void reveal())}
            >
              {phrase ? t('tips.settings.backup.hide') : t('tips.settings.backup.show')}
            </Button>
          }
        />
      </GroupedSection>
      {phrase ? (
        <>
          <Admonition type="warning">{t('tips.settings.backup.warning')}</Admonition>
          <Text selectable={false}>{phrase}</Text>
        </>
      ) : null}
    </View>
  );
}
