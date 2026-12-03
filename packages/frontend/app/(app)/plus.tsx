import { EmptyState } from '@/components/common/EmptyState.bloom';
import { useCheckoutConfiguration } from '@/hooks/useCheckoutConfiguration';
import { captureCheckoutReview, type CheckoutReview } from '@/lib/payments/checkoutReview';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { toast } from '@oxy.so/bloom/toast';
import { useLocalSearchParams, useRouter } from '@/lib/navigation/router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { SubscriptionPrice, type SubscriptionPlan } from '@oxy.so/bloom/subscription-plans';
import {
  SegmentedControl,
  SegmentedControlItem,
  SegmentedControlItemText,
} from '@oxy.so/bloom/segmented-control';
import { plusPriceMajorUnits, type PlusCadence } from '@/lib/payments/plusCheckout';
import { Text, Title, Subtitle } from '@oxy.so/bloom/typography';
import { Button } from '@oxy.so/bloom/button';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { RiBarChartLine } from '@oxy.so/bloom/icons/RiBarChartLine';
import { RiVerifiedBadgeLine } from '@oxy.so/bloom/icons/RiVerifiedBadgeLine';
import { RiTimeLine } from '@oxy.so/bloom/icons/RiTimeLine';
import { RiEditBoxLine } from '@oxy.so/bloom/icons/RiEditBoxLine';
import { RiVideoLine } from '@oxy.so/bloom/icons/RiVideoLine';
import { useTheme } from '@oxy.so/bloom/theme';
import { RiChat3Line } from '@oxy.so/bloom/icons/RiChat3Line';
import { usePlusOffer } from '@/hooks/usePlusOffer';
import { useMentionPlusFeatures } from '@/hooks/useMentionPlusFeatures';
import { isLocalCheckoutPreview } from '@/lib/payments/checkoutPreview';
import { PlusPaymentSheet } from '@/components/payments/PlusPaymentSheet';
import { PlusDisplayEstimate } from '@/components/payments/PlusDisplayEstimate.bloom';
import { useTranslation } from 'react-i18next';
import { toElement } from '@oxy.so/bloom-language/core';

// The provider harness already requires a development build. Keep its payer
// client and fixture UI out of the production graph, as on /checkout-playground.
const providerPreview = __DEV__
  ? (require('../../components/payments/plusProviderPreview') as typeof import('@/components/payments/plusProviderPreview'))
  : null;

/** Mention Plus is sold individually and is also included with Oxy One. */
export default function PlusScreen() {
  const router = useRouter();
  const routeParams = useLocalSearchParams<{ '#': string }>();
  const [checkoutBinding, setCheckoutBinding] = useState(
    () =>
      providerPreview?.localProviderTestBinding(
        typeof window === 'undefined' ? '' : (window.location?.href ?? ''),
        isLocalCheckoutPreview(),
      ) ?? null,
  );
  useEffect(() => {
    if (!checkoutBinding || typeof window === 'undefined' || !window.location) return;
    if (!routeParams['#'] && !window.location.hash) return;
    const clean = new URL(window.location.href);
    clean.hash = '';
    // Clear both Expo Router's hash parameter and browser history; otherwise navigation restores the capability.
    router.setParams({ '#': '' });
    window.history.replaceState(window.history.state, '', clean.toString());
  }, [checkoutBinding, router, routeParams['#']]);
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const [cadence, setCadence] = useState<PlusCadence>('month');
  const { offer, hasAccess, purchaseAvailable, failed, loading } = usePlusOffer(cadence);
  const features = useMentionPlusFeatures();
  const [paymentOpen, setPaymentOpen] = useState(false);
  const developmentCheckout = !!providerPreview && isLocalCheckoutPreview();
  const { user } = useAuth();
  const { activeSessionId } = useOxy();
  const scope = JSON.stringify([
    user?.id,
    activeSessionId,
    cadence,
    offer?.productId,
    offer?.offerId,
    offer?.offerVersion,
    offer?.price?.amountMinorUnits,
    offer?.price?.currency,
    hasAccess,
  ]);
  const configuration = useCheckoutConfiguration(
    developmentCheckout,
    user?.id,
    activeSessionId,
    scope,
  );
  const [preparation, setPreparation] = useState<{
    review: CheckoutReview;
    operationKey: string;
    scope: string;
  } | null>(null);
  const closePayment = () => {
    setPaymentOpen(false);
    setPreparation(null);
    setCheckoutBinding(null);
  };
  useEffect(() => {
    if (preparation && preparation.scope !== scope) {
      setPaymentOpen(false);
      setPreparation(null);
      setCheckoutBinding(null);
    }
  }, [scope, preparation]);
  const openPayment = () => {
    if (paymentOpen) return;
    if (developmentCheckout) {
      const review = captureCheckoutReview(offer);
      if (!review || review.interval !== cadence) {
        toast(t('plus.checkout.providerTest.bootstrapFailed'), { type: 'error' });
        return;
      }
      setPreparation({ review, operationKey: `mention_${crypto.randomUUID()}`, scope });
    }
    setPaymentOpen(true);
  };
  const [selected, setSelected] = useState('plus');
  const plans: SubscriptionPlan[] = [
    {
      id: 'free',
      label: t('plus.planFree'),
      subtitle: t('plus.freeSubtitle'),
      price: t('plus.planFree'),
      benefits: [
        {
          id: 'social',
          title: t('plus.freeBenefitSocial'),
          icon: <RiChat3Line size="lg" fill={colors.primary} />,
        },
        ...(features?.enforced
          ? [
              {
                id: 'edit',
                title: t('plus.freeBenefitEdit'),
                icon: <RiEditBoxLine size="lg" fill={colors.primary} />,
              },
            ]
          : []),
      ],
    },
    {
      id: 'plus',
      label: 'Plus',
      subtitle: t('plus.plusSubtitle'),
      price: offer?.price
        ? {
            amount: plusPriceMajorUnits(offer.price),
            currency: offer.price.currency,
            locale: i18n.language,
            suffix: t(`plus.payment.taxInclusiveSuffix.${offer.price.interval}`),
            description: offer.displayName,
          }
        : t(
            failed
              ? 'plus.payment.pricingUnavailable'
              : loading
                ? 'common.loading'
                : 'plus.payment.comingSoon',
          ),
      benefits: [
        {
          id: 'social',
          title: t('plus.freeBenefitSocial'),
          icon: <RiChat3Line size="lg" fill={colors.primary} />,
        },
        ...(features?.enforced
          ? [
              {
                id: 'insights',
                title: t('plus.benefitInsights'),
                icon: <RiBarChartLine size="lg" fill={colors.primary} />,
              },
              {
                id: 'schedule',
                title: t('plus.benefitSchedule'),
                icon: <RiTimeLine size="lg" fill={colors.primary} />,
              },
              {
                id: 'edit',
                title: t('plus.benefitEdit'),
                icon: <RiEditBoxLine size="lg" fill={colors.primary} />,
              },
              {
                id: 'video',
                title: t('plus.benefitVideo'),
                icon: <RiVideoLine size="lg" fill={colors.primary} />,
              },
            ]
          : []),
        ...(features?.goldCheckEnabled
          ? [
              {
                id: 'gold',
                title: t('settings.appearance.goldReputationCheck.title'),
                description: t('settings.appearance.goldReputationCheck.description'),
                icon: <RiVerifiedBadgeLine size="lg" fill={colors.primary} />,
              },
            ]
          : []),
      ],
    },
  ];

  const selectedPlan = plans.find((plan) => plan.id === selected);
  return (
    <Screen header={<PageHeader backLabel={t('common.back', { defaultValue: 'Back' })} />}>
      <ScreenScrollView>
        <View
          style={{
            width: '100%',
            maxWidth: 640,
            alignSelf: 'center',
            gap: 16,
            paddingHorizontal: 16,
            paddingTop: 24,
          }}
        >
          <Title variant="display-4-semibold" style={{ textAlign: 'center' }}>
            Mention {selectedPlan?.label}
          </Title>
          <Subtitle style={{ textAlign: 'center' }}>{selectedPlan?.subtitle}</Subtitle>
          {selectedPlan?.price &&
            (typeof selectedPlan.price === 'object' && 'amount' in selectedPlan.price ? (
              <SubscriptionPrice {...selectedPlan.price} />
            ) : (
              <Text style={{ textAlign: 'center' }}>{selectedPlan.price}</Text>
            ))}
          <View
            testID="plus-plan-selectors"
            style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <SegmentedControl
                label={t('plus.selectorLabel')}
                type="radio"
                size="sm"
                value={selected}
                onValueChange={(value) => {
                  if (!paymentOpen) setSelected(value);
                }}
              >
                {plans.map((plan) => (
                  <SegmentedControlItem key={plan.id} value={plan.id} disabled={paymentOpen}>
                    <SegmentedControlItemText>{plan.label}</SegmentedControlItemText>
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <SegmentedControl<PlusCadence>
                label={t('plus.payment.cadenceLabel')}
                type="radio"
                size="sm"
                value={cadence}
                onValueChange={(value) => {
                  if (!paymentOpen) setCadence(value);
                }}
              >
                <SegmentedControlItem value="month" disabled={paymentOpen}>
                  <SegmentedControlItemText>
                    {t('plus.payment.cadenceMonth')}
                  </SegmentedControlItemText>
                </SegmentedControlItem>
                <SegmentedControlItem value="year" disabled={paymentOpen}>
                  <SegmentedControlItemText>
                    {t('plus.payment.cadenceYearShort')}
                  </SegmentedControlItemText>
                </SegmentedControlItem>
              </SegmentedControl>
            </View>
          </View>
          {cadence === 'year' && (
            <Text variant="caption-1-regular" style={{ textAlign: 'center' }}>
              {t('plus.payment.annualDiscount')}
            </Text>
          )}
          <GroupedSection>
            {selectedPlan?.benefits.map((benefit) => (
              <GroupedSectionItem
                key={benefit.id}
                title={benefit.title}
                description={benefit.description}
                icon={benefit.icon}
                titleNumberOfLines={0}
                descriptionLines={0}
              />
            ))}
          </GroupedSection>
          {selected === 'plus' && (
            <Button
              size="lg"
              disabled={hasAccess || loading || (!developmentCheckout && !purchaseAvailable)}
              onPress={() => {
                if (!hasAccess && !loading && (developmentCheckout || purchaseAvailable))
                  openPayment();
              }}
            >
              {t(
                hasAccess
                  ? 'plus.payment.included'
                  : developmentCheckout || purchaseAvailable
                    ? 'plus.subscribe'
                    : failed
                      ? 'plus.payment.pricingUnavailable'
                      : 'plus.payment.comingSoon',
              )}
            </Button>
          )}
          <Button
            appearance="plain"
            tone="neutral"
            onPress={() => {
              void Linking.openURL('https://oxy.so/one');
            }}
          >
            {t('plus.exploreOxyOne')}
          </Button>
        </View>
        {selected === 'plus' &&
          offer?.price &&
          toElement(PlusDisplayEstimate({ price: offer.price }))}
        {selected === 'plus' &&
          !hasAccess &&
          !purchaseAvailable &&
          !failed &&
          !loading &&
          toElement(
            EmptyState({
              compact: true,
              illustration: 'commerce',
              subtitle: t('plus.payment.notReady'),
            }),
          )}
      </ScreenScrollView>
      {developmentCheckout &&
        providerPreview &&
        toElement(providerPreview.CheckoutPreviewBadge({ providerTest: true }))}
      {paymentOpen &&
        (developmentCheckout ? (
          providerPreview && preparation && preparation.scope === scope ? (
            toElement(
              providerPreview.PreparedPlusCheckout({
                review: preparation.review,
                configuration,
                href: typeof window === 'undefined' ? '' : (window.location?.href ?? ''),
                operationKey: preparation.operationKey,
                initialBinding: checkoutBinding ?? undefined,
                onClose: closePayment,
              }),
              // A new operation is a new checkout: its state and refs start over.
              preparation.operationKey,
            )
          ) : null
        ) : (
          <PlusPaymentSheet cadence={cadence} onClose={closePayment} />
        ))}
    </Screen>
  );
}
