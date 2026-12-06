import { useLayoutEffect, useRef, useState } from 'react';
import { Linking, Platform, Text, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import { toast } from '@oxy.so/bloom/toast';
import { parseContract, subjectProductAccessQueryCheck } from '@oxy.so/contracts/client';
import { authenticatedApiCall } from '@oxy.so/core';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import type { SheetPreparedCheckout } from '@peable.to/sdk/checkout/ui';
import { loadPeableCheckoutUi, PeableSheetCheckout } from './peableCheckoutUi';
import { useCheckoutOutcomeRefresh } from '@/hooks/useCheckoutOutcomeRefresh';
import { usePlusOffer } from '@/hooks/usePlusOffer';
import { loadPlusCheckoutRuntime } from '@/lib/payments/loadPlusCheckoutRuntime';
import {
  checkoutProviderFailureOf,
  checkoutProviderMessageKey,
} from '@/lib/payments/checkoutProviderError';
import type { getPlusCheckoutReview } from '@/lib/payments/plusBilling';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  checkoutUrl,
  includesPlus,
  plusPriceMajorUnits,
  type PlusCadence,
  type PlusOffer,
  type PlusOfferBinding,
} from '@/lib/payments/plusCheckout';
import { OXY_ANNEX_D_TERMS_URL, OXY_PAID_SERVICES_TERMS_URL } from '@/constants/mentionLegal';
import { Link } from '@/lib/navigation/router';
import { toElement } from '@oxy.so/bloom-language/core';
import { CountryPicker } from './CountryPicker.bloom';

/** Valid ISO 3166-1 alpha-2 country codes, uppercase. */
const VALID_COUNTRY = /^[A-Z]{2}$/;

// Capture i18n context for locale detection outside React render
let _detectedCountry: string | null = null;
let _detectedAt = 0;

type Outcome = 'pending' | 'fulfilled' | 'closed' | 'review' | null;

/** Account/session changes discard the entire private controller and any late completion. */
export function PlusPaymentSheet({
  onClose,
  cadence = 'month',
}: {
  onClose(): void;
  cadence?: PlusCadence;
}) {
  const { user } = useAuth();
  const { activeSessionId } = useOxy();
  return (
    <PaymentContent
      key={`${user?.id}:${activeSessionId}:${cadence}`}
      onClose={onClose}
      cadence={cadence}
    />
  );
}

function PaymentContent({ onClose, cadence }: { onClose(): void; cadence: PlusCadence }) {
  const { user, oxyServices, canUsePrivateApi, signIn } = useAuth();
  const { activeSessionId } = useOxy();
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const {
    offer: currentOffer,
    binding: currentBinding,
    loading,
    failed,
    hasAccess,
    purchaseAvailable,
  } = usePlusOffer(cadence);
  const [operation, setOperation] = useState<{
    offer: PlusOffer;
    binding: PlusOfferBinding;
    review: NonNullable<Awaited<ReturnType<typeof getPlusCheckoutReview>>>;
  } | null>(null);
  const offer = operation?.offer ?? currentOffer;
  const binding = operation?.binding ?? currentBinding;
  const checkoutReview = useQuery({
    queryKey: publicQueryKeys.mentionPlusCheckoutReview(),
    queryFn: async () => (await loadPlusCheckoutRuntime()).getPlusCheckoutReview(),
    enabled: purchaseAvailable && canUsePrivateApi,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const review = operation?.review ?? (checkoutReview.isError ? null : checkoutReview.data);
  const [acceptedReview, setAcceptedReview] = useState<string | null>(null);
  const reviewKey = JSON.stringify([
    binding,
    offer?.price,
    review?.termsVersion,
    review?.renewalDates[cadence],
  ]);
  const accepted = acceptedReview === reviewKey;
  const [country, setCountry] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [settled, setSettled] = useState(false);
  const scope = useRef({ active: false });
  const operationKey = useRef<string | null>(null);
  const pending = useRef(false);
  const started = useRef(false);
  const ownsBrowser = useRef(false);
  const reportedUnavailable = useRef(false);

  /** Detect a sensible default country from the device locale once on mount. */
  useLayoutEffect(() => {
    if (_detectedCountry === null && Date.now() - _detectedAt > 1000) {
      try {
        const rawRegion = (i18n as { region?: string }).region;
        if (
          typeof rawRegion === 'string' &&
          rawRegion.length <= 2 &&
          VALID_COUNTRY.test(rawRegion)
        ) {
          _detectedCountry = rawRegion.toUpperCase();
        }
      } catch {
        // noop
      }
      _detectedAt = Date.now();
    }
    if (_detectedCountry !== null) {
      setCountry(_detectedCountry);
      _detectedCountry = null;
    }
  }, [i18n]);

  useLayoutEffect(() => {
    const current = { active: canUsePrivateApi };
    scope.current = current;
    return () => {
      current.active = false;
      if (ownsBrowser.current) WebBrowser.dismissBrowser();
    };
  }, [canUsePrivateApi]);
  useLayoutEffect(() => {
    if (started.current || loading || reportedUnavailable.current) return;
    const message = hasAccess
      ? 'included'
      : failed
        ? 'failed'
        : !offer
          ? 'unavailable'
          : !purchaseAvailable
            ? 'notReady'
            : null;
    if (!message) return;
    reportedUnavailable.current = true;
    toast(t(`plus.payment.${message}`), { type: message === 'included' ? 'success' : 'error' });
    onClose();
  }, [loading, failed, hasAccess, offer, purchaseAvailable, onClose, t]);

  /** True when the buyer has declared a country and the terms are accepted. */
  const canProceed = accepted && !!country;

  /** Oxy owns both the durable operation and every access decision. This never charges a payment. */
  async function purchase(
    prepare: boolean,
    signal?: AbortSignal,
  ): Promise<SheetPreparedCheckout | undefined> {
    const attemptScope = scope.current;
    const isCurrent = () =>
      attemptScope.active && scope.current === attemptScope && !signal?.aborted;
    const { SheetPreparationError, sheetSourceFromUrl } = await loadPeableCheckoutUi();
    const price = offer?.price;
    if (!offer || !price || !binding || !user?.id || !canUsePrivateApi || !isCurrent())
      throw new SheetPreparationError(t('plus.payment.signInRequired'), 'not_created');
    if (!review || !accepted)
      throw new SheetPreparationError(t('plus.payment.failed'), 'not_created');
    if (pending.current) throw new SheetPreparationError(t('plus.payment.pending'), 'unknown');
    pending.current = true;
    started.current = true;
    setOperation({ offer, binding, review });
    try {
      // Recheck bundle/standalone access on the explicit Continue, before opening any new order.
      if (prepare && !operationKey.current) {
        const access = await authenticatedApiCall(oxyServices, activeSessionId, () => {
          if (!isCurrent()) throw new Error('Account changed');
          return oxyServices.billing.productAccess(
            parseContract(subjectProductAccessQueryCheck, {
              schemaVersion: 1,
              subjectAccountId: user.id,
              productId: offer.productId,
            }),
          );
        });
        if (!isCurrent()) return;
        if (includesPlus(access, user.id, binding)) {
          toast(t('plus.payment.included'), { type: 'success' });
          onClose();
          return;
        }
      }
      const runtime = await loadPlusCheckoutRuntime();
      operationKey.current ??= await runtime.getPlusCheckoutKey(user.id, binding);
      if (!isCurrent()) return;
      const key = operationKey.current;
      const result = await authenticatedApiCall(oxyServices, activeSessionId, () => {
        if (!isCurrent()) throw new Error('Account changed');
        return runtime.startPlusCheckout({
          expectedSubjectAccountId: user.id,
          offerId: offer.offerId,
          offerVersion: offer.offerVersion,
          idempotencyKey: key,
          country: country?.toUpperCase(),
          review: {
            immediateStart: true,
            termsVersion: review.termsVersion,
            amountMinorUnits: price.amountMinorUnits,
            currency: price.currency,
            renewalDate: review.renewalDates[cadence],
          },
        });
      });
      if (!isCurrent()) return;
      if (result.state === 'pending') {
        setOutcome('pending');
        if (!prepare) return;
        const source = result.checkoutUrl
          ? sheetSourceFromUrl(checkoutUrl(result.checkoutUrl))
          : null;
        if (source?.type !== 'checkout_session')
          throw new SheetPreparationError(t('plus.payment.pending'), 'unknown');
        return {
          source,
          expected: {
            amount: String(price.amountMinorUnits),
            currency: price.currency,
          },
        };
      }
      if (result.state === 'closed' || result.state === 'fulfilled') {
        // Clear only this terminal key; a newer operation from another tab must survive.
        await runtime.clearPlusCheckoutKey(user.id, binding, key).catch(() => undefined);
        if (!isCurrent()) return;
      }
      if (result.state === 'fulfilled') {
        setOutcome('fulfilled');
        await queryClient
          .invalidateQueries({
            queryKey: viewerQueryKeys.mentionPlusFeatures(user.id, activeSessionId),
          })
          .catch(() => undefined);
        if (isCurrent())
          await queryClient
            .invalidateQueries({
              queryKey: viewerQueryKeys.mentionPlusAccess(
                user.id,
                activeSessionId,
                binding.productId,
                binding.capabilityKey,
              ),
            })
            .catch(() => undefined);
        if (prepare && isCurrent()) {
          toast(t('plus.payment.fulfilled'), { type: 'success' });
          onClose();
        }
        return;
      }
      if (result.state === 'closed') setOutcome('closed');
      if (!prepare && result.state === 'unconfigured') {
        setOutcome('review');
        toast(t('plus.payment.unavailable'), { type: 'error' });
        onClose();
        return;
      }
      throw new SheetPreparationError(
        t(`plus.payment.${result.state === 'unconfigured' ? 'unavailable' : result.state}`),
        'unknown',
      );
    } catch (error) {
      if (!isCurrent()) return;

      // Handle the country-block error before falling through to provider errors.
      if (
        error instanceof Error &&
        (('code' in error &&
          (error as { code?: string }).code === 'PURCHASES_UNAVAILABLE_IN_COUNTRY') ||
          error.response?.data?.error === 'PURCHASES_UNAVAILABLE_IN_COUNTRY')
      ) {
        throw new SheetPreparationError(
          t('plus.payment.unavailableInCountry'),
          'unavailable_in_country',
        );
      }

      if (error instanceof SheetPreparationError) throw error;
      const reviewRequired =
        error instanceof Error &&
        (error.message === 'PAYMENT_REVIEW_REQUIRED' ||
          ('code' in error && error.code === 'PAYMENT_REVIEW_REQUIRED'));
      if (reviewRequired) {
        setOutcome('review');
        if (!prepare) {
          toast(t('plus.payment.review'), { type: 'error' });
          onClose();
          return;
        }
      }
      // A provider refusal is never shown as the provider said it: the payer gets
      // Mention's own copy, and Continue retries the same durable checkout.
      const providerFailure = checkoutProviderFailureOf(error);
      throw new SheetPreparationError(
        t(
          providerFailure
            ? checkoutProviderMessageKey(providerFailure)
            : reviewRequired
              ? 'plus.payment.review'
              : 'plus.payment.failed',
        ),
        'unknown',
      );
    } finally {
      if (scope.current === attemptScope) pending.current = false;
    }
  }
  // The sheet finishing never grants Plus: Oxy's authoritative operation is read once when the
  // sheet settles, again on each `product_access_changed` signal and each return to the app, and
  // never on a timer. A terminal outcome stops every further read.
  useCheckoutOutcomeRefresh(
    settled && outcome !== 'fulfilled' && outcome !== 'closed' && outcome !== 'review',
    () => purchase(false),
  );

  if (!offer?.price || !binding) return null;
  const price = offer.price;
  const firstRenewal =
    review &&
    new Intl.DateTimeFormat(i18n.language, {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(new Date(review.renewalDates[cadence]));
  const checkoutTotal = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: price.currency,
  }).format(plusPriceMajorUnits(price));
  const termsLabel = t('plus.payment.termsLink');
  const [beforeTerms, afterTerms] = t('plus.payment.immediateStart', { terms: '<terms>' }).split(
    '<terms>',
  );
  return (
    <PeableSheetCheckout
      preparation={{
        key: `${user?.id}:${activeSessionId}:${binding.offerId}:${binding.offerVersion}`,
        request: {
          merchant: 'Mention',
          currency: price.currency,
          dueTodayMinorUnits: price.amountMinorUnits,
          items: [
            {
              id: offer.offerId,
              name: offer.displayName,
              detail: t(`plus.payment.cadence${price.interval === 'year' ? 'Year' : 'Month'}`),
              quantity: 1,
              amountMinorUnits: price.amountMinorUnits,
            },
          ],
          recurring: { amountMinorUnits: price.amountMinorUnits, interval: price.interval },
          requiresShipping: false,
          requiresContact: false,
          paymentMethods: price.currency === 'FAIR' ? ['faircoin'] : ['card', 'faircoin'],
        },
        initialDetails: { email: user?.email ?? '' },
        ...(user
          ? {
              accountSummary: {
                name: user.name?.displayName ?? user.username ?? 'Oxy',
                ...(user.email ? { detail: user.email } : {}),
              },
            }
          : {}),
        renderAdditionalDetails: ({ disabled }) => (
          <View className="gap-3">
            {canUsePrivateApi && (
              <>
                <Text>
                  {t(
                    price.interval === 'month'
                      ? 'plus.payment.monthlyPrice'
                      : 'plus.payment.yearlyPrice',
                    { price: checkoutTotal },
                  )}
                </Text>
                {firstRenewal ? (
                  <Text>{t('plus.settings.firstRenewal', { date: firstRenewal })}</Text>
                ) : (
                  <Text>
                    {t(checkoutReview.isError ? 'plus.payment.notReady' : 'common.loading')}
                  </Text>
                )}
              </>
            )}
            {toElement(CountryPicker({ selected: country, onSelect: setCountry }))}
            <View className="flex-row items-start gap-2">
              <Checkbox
                accessibilityLabel={t('plus.payment.immediateStart', { terms: termsLabel })}
                checked={accepted}
                disabled={
                  disabled || operation !== null || !canUsePrivateApi || !review || !canProceed
                }
                onCheckedChange={(checked) => setAcceptedReview(checked ? reviewKey : null)}
              />
              <Text className="flex-1">
                {beforeTerms}
                <Link
                  href={OXY_PAID_SERVICES_TERMS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline"
                >
                  {termsLabel}
                </Link>
                {afterTerms}
              </Text>
            </View>
            <Link
              href={OXY_ANNEX_D_TERMS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline"
            >
              {t('plus.payment.annexD')}
            </Link>
            {!canUsePrivateApi && (
              <Button onPress={() => void signIn()}>{t('plus.payment.signIn')}</Button>
            )}
          </View>
        ),
        canContinue:
          canUsePrivateApi &&
          !!review &&
          accepted &&
          !!country &&
          (operation !== null || (purchaseAvailable && !hasAccess)),
        createSession: async (_details, { signal }) => {
          const result = await purchase(true, signal);
          if (!result) {
            const { SheetPreparationError } = await loadPeableCheckoutUi();
            throw new SheetPreparationError(t('plus.payment.pending'), 'unknown');
          }
          return result;
        },
      }}
      locale={i18n.language}
      presentation={{
        merchant: 'Mention',
        recurring: { interval: price.interval },
        itemDetail: () => t(`plus.payment.cadence${price.interval === 'year' ? 'Year' : 'Month'}`),
      }}
      openUrl={async (url, kind) => {
        if (!scope.current.active) return;
        if (kind === 'wallet') {
          if (Platform.OS === 'web') window.location.href = url;
          else await Linking.openURL(url);
          return;
        }
        if (Platform.OS === 'web') {
          const page = window.open('about:blank', '_blank');
          if (!page) toast(t('plus.payment.blocked'), { type: 'error' });
          else {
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
      }}
      onSettled={() => setSettled(true)}
      outcome={outcome === 'fulfilled' ? 'succeeded' : outcome === 'closed' ? 'failed' : null}
      onUnavailable={() => {
        toast(t('plus.payment.failed'), { type: 'error' });
        onClose();
      }}
      onClose={onClose}
    />
  );
}
