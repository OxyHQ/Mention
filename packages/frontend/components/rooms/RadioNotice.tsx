import { useState } from 'react';
import { Text, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { Textarea } from '@oxy.so/bloom/textarea';
import { toast } from '@oxy.so/bloom/toast';
import { useTranslation } from 'react-i18next';
import { roomsService, type RoomRadio } from '@/lib/syraApi';
import { openExternalLink } from '@/utils/openExternalLink';

/** What Syra accepts as a reason; longer is refused. */
const REASON_MAX_LENGTH = 1000;

/**
 * What a room says when it plays an official radio station: whose broadcast it
 * is, that it is played from the station's own website (it does not broadcast on
 * Mention), a link to that website, and "Retirar" — anyone, the station included,
 * can ask for the room to come down. The request goes to Syra's admin queue; it
 * never removes the room by itself.
 *
 * `openExternalLink` opens the site in a new tab with `noopener,noreferrer` on the
 * web and in the in-app browser on a phone.
 */
export function RadioNotice({ radio }: { radio: RoomRadio }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (!reason.trim() || sending) return;
    setSending(true);
    try {
      const sent = await roomsService.requestRadioRemoval(radio.id, reason);
      if (sent) {
        toast(t('agora.radio.removalSent'), { type: 'success' });
        setAsking(false);
        setReason('');
      } else {
        toast(t('agora.radio.removalFailed'), { type: 'error' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <View className="mx-4 mt-4 rounded-2xl border border-border p-3" testID="radio-notice">
      <Text className="text-sm leading-5 text-foreground">
        {t('agora.radio.label', { station: radio.stationName })}
      </Text>
      <View className="mt-2 flex-row flex-wrap gap-2">
        <Button
          appearance="subtle"
          tone="accent"
          size="sm"
          accessibilityRole="link"
          onPress={() => void openExternalLink(radio.officialSiteUrl)}
        >
          {t('agora.radio.officialSite')}
        </Button>
        {asking ? null : (
          <Button appearance="subtle" tone="neutral" size="sm" onPress={() => setAsking(true)}>
            {t('agora.radio.requestRemoval')}
          </Button>
        )}
      </View>
      {asking ? (
        <View className="mt-2 gap-2">
          <Textarea
            value={reason}
            onChangeText={setReason}
            maxLength={REASON_MAX_LENGTH}
            placeholder={t('agora.radio.removalPrompt')}
            rows={3}
          />
          <View className="flex-row gap-2">
            <Button size="sm" onPress={send} loading={sending} disabled={!reason.trim()}>
              {t('agora.radio.removalSend')}
            </Button>
            <Button appearance="subtle" tone="neutral" size="sm" onPress={() => setAsking(false)}>
              {t('agora.radio.removalCancel')}
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}
