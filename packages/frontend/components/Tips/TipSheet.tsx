import { useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { useTranslation } from 'react-i18next';
import { Admonition } from '@oxy.so/bloom/admonition';
import { Button } from '@oxy.so/bloom/button';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { useAuth } from '@oxy.so/services/ui/client';
import {
  formatFairBaseUnits,
  parseFairAmount,
  TIP_PRESET_FAIR_AMOUNTS,
} from '@mention/shared-types/tips';
import { createLogger } from '@oxy.so/core/logger';
import { loadPeableCheckoutUi } from '@/components/payments/peableCheckoutUi';
import { tipService } from '@/services/tipService';
import { useTipCheckoutStore } from '@/stores/tipCheckoutStore';
import { tipErrorKey } from './tipErrors';

const logger = createLogger('TipSheet');

const AMOUNT_ERROR_KEYS = {
  empty: 'tips.sheet.amountEmpty',
  format: 'tips.sheet.amountFormat',
  precision: 'tips.sheet.amountPrecision',
  too_small: 'tips.sheet.amountTooSmall',
  too_large: 'tips.sheet.amountTooLarge',
} as const;

export interface TipSheetProps {
  creatorId: string;
  /** How the creator is named in the sheet: their display name, else their handle. */
  creatorName: string;
  /** The post the tip is sent from, when it is. */
  postId?: string;
  /** Closes the sheet. */
  onClose(): void;
}

/**
 * The amount step of a tip: a preset or a typed FAIR amount, the plain risk note, and Continue, which opens the
 * tip and hands its Peable checkout to `TipCheckoutHost`. Nothing is charged here and nothing is converted: the
 * sheet speaks FAIR only, and never a value in any other currency.
 */
export function TipSheet({ creatorId, creatorName, postId, onClose }: TipSheetProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [preset, setPreset] = useState<number | null>(TIP_PRESET_FAIR_AMOUNTS[1]);
  const [custom, setCustom] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  // One key per (amount): the same attempt finds the same tip, a new amount is a new tip.
  const attempt = useRef<{ amount: number; key: string } | null>(null);

  const typed = custom.trim() !== '';
  const parsed = useMemo(
    () =>
      typed
        ? parseFairAmount(custom)
        : preset !== null
          ? parseFairAmount(String(preset))
          : ({ ok: false, reason: 'empty' } as const),
    [custom, preset, typed],
  );

  const amountError =
    parsed.ok || (!touched && !typed) ? null : t(AMOUNT_ERROR_KEYS[parsed.reason]);

  async function send() {
    setTouched(true);
    if (!parsed.ok || !user?.id || busy) return;
    const amountFairBaseUnits = parsed.baseUnits;
    if (attempt.current?.amount !== amountFairBaseUnits) {
      attempt.current = { amount: amountFairBaseUnits, key: randomUUID() };
    }
    setBusy(true);
    try {
      const { tip, clientSecret } = await tipService.start({
        creatorId,
        amountFairBaseUnits,
        idempotencyKey: attempt.current.key,
        ...(postId ? { postId } : {}),
      });
      if (!clientSecret) {
        // Already settled, or its checkout can no longer be paid: say so rather than open nothing.
        toast(t(tip.status === 'settled' ? 'tips.checkout.sent' : 'tips.checkout.closed'), {
          type: tip.status === 'settled' ? 'success' : 'error',
        });
        onClose();
        return;
      }
      // The checkout's one async entry, shared with Boost and Plus (Metro would otherwise promote the Peable
      // sheet into the JavaScript every page downloads).
      const source = (await loadPeableCheckoutUi()).sessionSource(clientSecret);
      if (!source) {
        toast(t('tips.checkout.unavailable'), { type: 'error' });
        onClose();
        return;
      }
      useTipCheckoutStore.getState().open({
        tipId: tip.id,
        source,
        amountFairBaseUnits,
        viewerId: user.id,
      });
      onClose();
    } catch (error) {
      logger.warn('Could not open a tip', { error });
      toast(t(tipErrorKey(error), { name: creatorName }), { type: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <View className="gap-4 px-4 pt-2 pb-6">
      <View className="gap-1">
        <Text className="text-foreground text-lg font-bold">
          {t('tips.sheet.title', { name: creatorName })}
        </Text>
        <Text className="text-muted-foreground text-sm">
          {t('tips.sheet.subtitle', { name: creatorName })}
        </Text>
      </View>

      <View className="flex-row flex-wrap gap-2">
        {TIP_PRESET_FAIR_AMOUNTS.map((amount) => {
          const selected = !typed && preset === amount;
          return (
            <Button
              key={amount}
              size="sm"
              appearance={selected ? 'solid' : 'outline'}
              tone={selected ? 'accent' : 'neutral'}
              pressed={selected}
              onPress={() => {
                setPreset(amount);
                setCustom('');
              }}
            >
              {t('tips.sheet.presetAmount', { amount })}
            </Button>
          );
        })}
      </View>

      <View className="gap-1">
        <TextFieldInput
          label={t('tips.sheet.customLabel')}
          placeholder={t('tips.sheet.customPlaceholder')}
          value={custom}
          onValueChange={(value) => {
            setCustom(value);
            if (value.trim() !== '') setPreset(null);
          }}
          keyboardType="decimal-pad"
          inputMode="decimal"
          autoCorrect={false}
          maxLength={18}
          invalid={amountError !== null}
          onBlur={() => setTouched(true)}
          onSubmitEditing={() => void send()}
        />
        {amountError ? (
          <Text className="text-destructive text-sm" accessibilityRole="alert">
            {amountError}
          </Text>
        ) : null}
      </View>

      <Admonition type="warning">{t('tips.sheet.risk')}</Admonition>
      <Text className="text-muted-foreground text-xs">
        {t('tips.sheet.direct', { name: creatorName })}
      </Text>

      <View className="flex-row justify-end gap-2">
        <Button appearance="subtle" tone="neutral" onPress={onClose} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button onPress={() => void send()} disabled={busy || !parsed.ok} loading={busy}>
          {parsed.ok
            ? t('tips.sheet.continueWithAmount', { amount: formatFairBaseUnits(parsed.baseUnits) })
            : t('tips.sheet.continue')}
        </Button>
      </View>
    </View>
  );
}
