import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import * as WebBrowser from 'expo-web-browser';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { PeableSheetCheckout, sessionSource, type SheetOutcome } from '@peable.to/sdk/checkout/ui';
import { createLogger } from '@oxy.so/core/logger';
import { tipService } from '@/services/tipService';
import type { ActiveTipCheckout } from '@/stores/tipCheckoutStore';

const logger = createLogger('TipPaymentSheet');

/** How often a settled checkout is asked whether the tip is confirmed, and how long that goes on. */
const POLL_MS = 3_000;
const POLL_LIMIT = 100;

/**
 * A tip's Peable checkout, paid in Peable's sheet (`PeableSheetCheckout`, the one Plus uses). The sheet reports
 * what the GATEWAY says about the order; whether the tip is settled is Mention's own server's answer
 * (`GET /tips/:id`, which reads Peable), and only that shows success. A FAIR checkout pays the creator's own
 * wallet straight from the tipper's, so the sheet never shows a card, a fee or a value in another currency.
 */
export function TipPaymentSheet({
  checkout,
  onClose,
}: {
  checkout: ActiveTipCheckout;
  onClose(): void;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [settled, setSettled] = useState(false);
  const [outcome, setOutcome] = useState<SheetOutcome>(null);
  const ownsBrowser = useRef(false);
  const source = useMemo(() => sessionSource(checkout.clientSecret), [checkout.clientSecret]);
  const viewerId = user?.id;

  useEffect(
    () => () => {
      if (ownsBrowser.current) WebBrowser.dismissBrowser();
    },
    [],
  );

  // Once the gateway closed the order, ask our own server until it says where the tip ended.
  useEffect(() => {
    if (!settled || outcome !== null) return;
    let cancelled = false;
    let attempts = 0;
    const tick = async () => {
      attempts += 1;
      try {
        const tip = await tipService.get(checkout.tipId);
        if (cancelled) return;
        if (tip.status === 'settled') {
          setOutcome('succeeded');
          toast(t('tips.checkout.sent'), { type: 'success' });
          return;
        }
        if (tip.status === 'failed' || tip.status === 'expired') {
          setOutcome('failed');
          toast(t('tips.checkout.failed'), { type: 'error' });
          return;
        }
      } catch (error) {
        logger.warn('Could not read a tip', { error });
      }
      if (!cancelled && attempts < POLL_LIMIT) timer = setTimeout(tick, POLL_MS);
    };
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(tick, 0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [settled, outcome, checkout.tipId, t]);

  const openUrl = useCallback(async (url: string, kind: 'wallet' | 'hosted') => {
    if (kind === 'wallet') {
      if (Platform.OS === 'web') window.location.href = url;
      else await Linking.openURL(url);
      return;
    }
    if (Platform.OS === 'web') {
      const page = window.open('about:blank', '_blank');
      if (page) {
        page.opener = null;
        page.location.replace(url);
      }
      return;
    }
    ownsBrowser.current = true;
    try {
      await WebBrowser.openBrowserAsync(url);
    } finally {
      ownsBrowser.current = false;
    }
  }, []);

  if (!source || checkout.viewerId !== viewerId) return null;
  return (
    <PeableSheetCheckout
      source={source}
      locale={i18n.language}
      // What the tipper reviewed: this many FAIR, before anything else.
      expected={{ amount: String(checkout.amountFairBaseUnits), currency: 'FAIR' }}
      openUrl={openUrl}
      onSettled={() => setSettled(true)}
      outcome={outcome}
      onUnavailable={() => {
        toast(t('tips.checkout.unavailable'), { type: 'error' });
        onClose();
      }}
      onClose={onClose}
    />
  );
}
