import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { View } from 'react-native';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Button } from '@oxy.so/bloom/button';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import { Field } from '@oxy.so/bloom/field';
import { ListItem } from '@oxy.so/bloom/list';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { Text } from '@oxy.so/bloom/typography';
import type { SheetCheckoutSource } from '@peable.to/sdk/checkout/ui';
import { useTranslation } from 'react-i18next';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { authenticatedClient, isNotFoundError } from '@/utils/api';
import { normalizeApiError } from '@/utils/apiError';
import { isRecord } from '@/utils/isRecord';
import {
  createCheckoutRequestId,
  loadPeableCheckoutUi,
  PeableSheetCheckout,
} from '@/components/payments/peableCheckoutUi';
import { OXY_BOOST_TERMS_URL } from '@/constants/mentionLegal';
import { Link } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { toElement } from '@oxy.so/bloom-language/core';
import { BoostControls } from './BoostControls.bloom';
import type {
  BoostCheckoutResponse,
  BoostCheckoutReview,
  BoostCheckoutUpdate,
  BoostDetails,
  PromotionAmount,
} from '@/types/boost';

const REASON_KEYS: Readonly<Record<string, string>> = {
  political: 'promotion.ineligible.political',
  'political-content': 'promotion.ineligible.political',
  'buyer-protected': 'promotion.ineligible.protected',
  'not-original': 'promotion.ineligible.original',
  'not-public': 'promotion.ineligible.public',
  'not-published': 'promotion.ineligible.published',
  'audience-closed': 'promotion.ineligible.audience',
  'content-restricted': 'promotion.ineligible.restricted',
  'category-excluded': 'promotion.ineligible.category',
  'not-classified': 'promotion.ineligible.pending',
  reported: 'promotion.ineligible.reported',
  'others-boost-disabled': 'promotion.ineligible.othersDisabled',
};

interface Props {
  endpoint: string;
  postId: string;
  initial: BoostDetails;
  ownPost: boolean;
  signal: AbortSignal;
  onBalance: (balance: PromotionAmount) => void;
  onUnavailable: () => void;
  onClose: () => void;
}

type Checkout = {
  source: Extract<SheetCheckoutSource, { type: 'checkout_session' }>;
  amountMinor: string;
  currency: string;
  livemode: boolean;
};

type PageList = 'boosters' | 'withdrawals';

function appendNew<T>(current: T[], next: T[], identity: (item: T) => string): T[] {
  const seen = new Set(current.map(identity));
  return [...current, ...next.filter((item) => !seen.has(identity(item)))];
}

export default function BoostSheet({
  endpoint,
  postId,
  initial,
  ownPost,
  signal,
  onBalance,
  onUnavailable,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [details, setDetails] = useState(initial);
  const [amount, setAmount] = useState('');
  const [politicalDeclaration, setPoliticalDeclaration] = useState(false);
  const [immediateStartAcknowledged, setImmediateStartAcknowledged] = useState(false);
  const [pagination, setPagination] = useState<{ list: PageList; failed: boolean }>();
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<
    'checkoutUnavailable' | 'checkoutFailed' | 'paymentSubmitted' | 'reviewChanged'
  >();
  const [rejection, setRejection] = useState<{ reasons: string[]; decisionId?: string }>();
  const [checkout, setCheckout] = useState<Checkout>();
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const pendingContribution = useRef<string | undefined>(undefined);
  const queryClient = useQueryClient();
  const viewerId = user?.id;
  const [review, setReview] = useState<BoostCheckoutReview>();
  const [reviewFailed, setReviewFailed] = useState(false);
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const inFlight = useRef(false);
  const request = useRef<{ id: string; review: string } | undefined>(undefined);
  const paging = useRef(false);
  const readVersion = useRef(0);

  const currency = details.minimum.currency;
  const amountLabel = t('promotion.amount', { currency });
  const money = new Intl.NumberFormat(i18n.language, { style: 'currency', currency });
  const termsLabel = t('promotion.termsLink');
  const [beforeTerms, afterTerms] = t('promotion.immediateStart', { terms: '<terms>' }).split(
    '<terms>',
  );
  const digits = money.resolvedOptions().maximumFractionDigits ?? 2;
  const factor = 10 ** digits;
  const minimum = Math.max(details.minimum.amount, (review?.minAmountMinorUnits ?? 0) / factor);
  const maximum = review?.maxAmountMinorUnits;
  const normalizedAmount = amount.trim().replace(',', '.');
  const parsedAmount = Number(normalizedAmount);
  const decimalPlaces = normalizedAmount.split('.')[1]?.length ?? 0;
  const minorUnits = Math.round(parsedAmount * factor);
  const validAmount =
    /^\d+(?:\.\d+)?$/.test(normalizedAmount) &&
    parsedAmount > 0 &&
    parsedAmount >= minimum &&
    (maximum === undefined || minorUnits <= maximum) &&
    Number.isSafeInteger(minorUnits) &&
    decimalPlaces <= digits;

  // Review comes from billing and is bound to the affirmative acknowledgement.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reviewAttempt explicitly requests a fresh review.
  useEffect(() => {
    if (!details.eligible || signal.aborted) return;
    let active = true;
    void authenticatedClient
      .get<BoostCheckoutReview>(`${endpoint}/checkout`, { signal })
      .then(({ data }) => {
        if (!active || signal.aborted) return;
        if (typeof data.termsVersion === 'string' && data.termsVersion) setReview(data);
        else setReviewFailed(true);
      })
      .catch(() => {
        if (active && !signal.aborted) setReviewFailed(true);
      });
    return () => {
      active = false;
    };
  }, [details.eligible, endpoint, signal, reviewAttempt]);

  function reloadReview() {
    setReview(undefined);
    setReviewFailed(false);
    setImmediateStartAcknowledged(false);
    setReviewAttempt((attempt) => attempt + 1);
  }

  function hide() {
    onUnavailable();
    onClose();
  }

  async function loadMore(list: PageList) {
    const boosters = list === 'boosters';
    const cursor = boosters ? details.boostersNextCursor : details.withdrawalsNextCursor;
    if (signal.aborted || !cursor || paging.current) return;
    const version = readVersion.current;
    paging.current = true;
    setPagination({ list, failed: false });
    try {
      const { data } = await authenticatedClient.get<BoostDetails>(endpoint, {
        params: boosters ? { currency, cursor } : { currency, withdrawalsCursor: cursor },
        signal,
      });
      if (signal.aborted || version !== readVersion.current) return;
      if (!data.enabled) {
        hide();
        return;
      }
      setDetails((current) => ({
        ...data,
        boosters: boosters
          ? appendNew(current.boosters, data.boosters, (booster) => booster.oxyUserId)
          : current.boosters,
        boostersNextCursor: boosters ? data.boostersNextCursor : current.boostersNextCursor,
        withdrawableContributions: boosters
          ? current.withdrawableContributions
          : appendNew(
              current.withdrawableContributions ?? [],
              data.withdrawableContributions ?? [],
              (contribution) => contribution.id,
            ),
        withdrawalsNextCursor: boosters
          ? current.withdrawalsNextCursor
          : data.withdrawalsNextCursor,
      }));
      onBalance(data.remaining);
    } catch (error) {
      if (signal.aborted || version !== readVersion.current) return;
      if (isNotFoundError(error)) hide();
      else setPagination({ list, failed: true });
    } finally {
      paging.current = false;
      if (!signal.aborted) setPagination((state) => (state?.failed ? state : undefined));
    }
  }

  async function refreshDetails() {
    const version = ++readVersion.current;
    const { data } = await authenticatedClient.get<BoostDetails>(endpoint, {
      params: { currency },
      signal,
    });
    if (signal.aborted || version !== readVersion.current) return;
    if (!data.enabled) {
      hide();
      return;
    }
    setDetails(data);
    onBalance(data.remaining);
  }

  function finishCheckout() {
    request.current = undefined;
    pendingContribution.current = undefined;
    setStatus('paymentSubmitted');
    setAmount('');
    setPoliticalDeclaration(false);
    setImmediateStartAcknowledged(false);
    if (!signal.aborted) void refreshDetails().catch(() => undefined);
  }

  function settleFromServer(status: BoostCheckoutUpdate['status']) {
    setCheckout(undefined);
    setCheckoutOpen(false);
    if (status === 'paid') {
      finishCheckout();
    } else {
      request.current = undefined;
      pendingContribution.current = undefined;
      setImmediateStartAcknowledged(false);
      setStatus('checkoutFailed');
    }
  }

  const applyCheckoutUpdate = useEffectEvent(settleFromServer);
  useEffect(() => {
    const cacheKey = viewerQueryKeys.boostCheckout(viewerId, postId);
    const checkoutHash = hashKey(cacheKey);
    return queryClient.getQueryCache().subscribe(({ type, query }) => {
      if (type !== 'updated' || signal.aborted || query.queryHash !== checkoutHash) return;
      const update = queryClient.getQueryData<BoostCheckoutUpdate>(cacheKey);
      if (update && update.contributionId === pendingContribution.current)
        applyCheckoutUpdate(update.status);
    });
  }, [postId, queryClient, viewerId, signal]);

  async function startCheckout() {
    if (signal.aborted || inFlight.current || !details.eligible) return;
    if (checkout) {
      setCheckoutOpen(true);
      return;
    }
    if (!review || !politicalDeclaration || !immediateStartAcknowledged || !validAmount) return;
    inFlight.current = true;
    setStatus(undefined);
    setRejection(undefined);
    setSubmitting(true);
    try {
      const { sessionSource } = await loadPeableCheckoutUi();
      if (signal.aborted) return;
      const checkoutReview = JSON.stringify([minorUnits, currency, review.termsVersion]);
      if (request.current?.review !== checkoutReview) {
        request.current = { id: createCheckoutRequestId(), review: checkoutReview };
      }
      const { data } = await authenticatedClient.post<BoostCheckoutResponse>(
        `${endpoint}/contributions`,
        {
          amount: parsedAmount,
          currency,
          political: false,
          immediateStartAcknowledged: true,
          termsVersion: review.termsVersion,
          requestId: request.current.id,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (data.contribution.status === 'paid' && !data.checkout) {
        finishCheckout();
        return;
      }
      if (data.contribution.status === 'pending_payment') {
        const update = queryClient.getQueryData<BoostCheckoutUpdate>(
          viewerQueryKeys.boostCheckout(viewerId, postId),
        );
        if (update?.contributionId === data.contribution.id) {
          settleFromServer(update.status);
          return;
        }
        pendingContribution.current = data.contribution.id;
      }
      const payment = data.checkout;
      if (
        !payment ||
        payment.currency !== currency ||
        !Number.isSafeInteger(payment.checkoutAmountMinorUnits) ||
        payment.checkoutAmountMinorUnits <= 0 ||
        payment.checkoutAmountMinorUnits > minorUnits
      ) {
        setStatus('checkoutUnavailable');
        return;
      }
      const source = sessionSource(payment.clientSecret);
      if (!source) {
        setStatus('checkoutUnavailable');
        return;
      }
      setCheckout({
        source,
        amountMinor: String(payment.checkoutAmountMinorUnits),
        currency: payment.currency,
        livemode: payment.livemode,
      });
      setCheckoutOpen(true);
    } catch (error) {
      if (signal.aborted) return;
      const { status, code } = normalizeApiError(error);
      if (status === 404) hide();
      else if (status === 503 || code === 'payment_unavailable') setStatus('checkoutUnavailable');
      else if (
        status === 409 &&
        (code === 'CHECKOUT_REVIEW_CHANGED' || code === 'BOOST_CREDIT_PERIOD_CHANGED')
      ) {
        request.current = undefined;
        reloadReview();
        setStatus('reviewChanged');
      } else if (status === 422) {
        const body = isRecord(error) && isRecord(error.details) ? error.details : undefined;
        const reasons = Array.isArray(body?.reasons)
          ? body.reasons.filter((reason): reason is string => typeof reason === 'string')
          : [];
        if (reasons.length) {
          setRejection({
            reasons,
            decisionId: typeof body?.decisionId === 'string' ? body.decisionId : undefined,
          });
        } else setStatus('checkoutFailed');
        await refreshDetails().catch(() => undefined);
      } else {
        setStatus('checkoutFailed');
      }
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setSubmitting(false);
    }
  }

  const reasons = rejection?.reasons ?? (details.eligible ? undefined : details.ineligibleReasons);
  const eligible = details.eligible && !rejection;
  const canRemove = ownPost && (details.canRemove ?? details.remaining.amount > 0);
  const boosterPagination = pagination?.list === 'boosters' ? pagination : undefined;
  const withdrawalPagination = pagination?.list === 'withdrawals' ? pagination : undefined;

  return (
    <View className="gap-5 pb-3">
      <View className="gap-2">
        <Text accessibilityRole="header" className="font-semibold">
          {t('promotion.boostedBy')}
        </Text>
        {details.boosters.length ? (
          details.boosters.map((booster) => {
            const handle = `@${booster.handle.replace(/^@/, '')}`;
            return (
              <ListItem
                key={booster.oxyUserId}
                title={booster.displayName || handle}
                supporting={booster.displayName ? handle : undefined}
                leading={
                  <Avatar source={booster.avatar} size={32} variant={MEDIA_VARIANT_AVATAR} />
                }
              />
            );
          })
        ) : (
          <Text className="text-muted-foreground">{t('promotion.noBoosters')}</Text>
        )}
        {boosterPagination?.failed && (
          <Text accessibilityRole="alert">{t('promotion.boostersLoadFailed')}</Text>
        )}
        {details.boostersNextCursor && (
          <Button
            appearance="plain"
            loading={!!boosterPagination && !boosterPagination.failed}
            onPress={() => void loadMore('boosters')}
          >
            {boosterPagination?.failed ? t('common.retry') : t('promotion.moreBoosters')}
          </Button>
        )}
      </View>
      {toElement(
        BoostControls({
          removal: canRemove
            ? {
                endpoint: `${endpoint}/remove`,
                onRemoved: () => {
                  readVersion.current++;
                  const remaining = { ...details.remaining, amount: 0 };
                  setDetails((current) => ({ ...current, canRemove: false, remaining }));
                  onBalance(remaining);
                },
              }
            : undefined,
          withdrawals: details.withdrawableContributions ?? [],
          getSignal: () => signal,
          moreWithdrawals: details.withdrawalsNextCursor
            ? {
                load: () => void loadMore('withdrawals'),
                busy: !!withdrawalPagination && !withdrawalPagination.failed,
                failed: !!withdrawalPagination?.failed,
              }
            : undefined,
          onWithdraw: (id) => {
            setDetails((current) => ({
              ...current,
              withdrawableContributions: current.withdrawableContributions?.filter(
                (contribution) => contribution.id !== id,
              ),
            }));
            void refreshDetails().catch(() => undefined);
          },
        }),
      )}
      {eligible ? (
        <View className="gap-3">
          <Text accessibilityRole="header" className="font-semibold">
            {t('promotion.topUp')}
          </Text>
          <Field
            label={amountLabel}
            description={
              maximum === undefined
                ? t('promotion.minimum', { amount: money.format(minimum) })
                : t('promotion.amountRange', {
                    minimum: money.format(minimum),
                    maximum: money.format(maximum / factor),
                  })
            }
            required
          >
            <TextFieldInput
              label={amountLabel}
              value={amount}
              onChangeText={(value) => {
                setAmount(value);
                setImmediateStartAcknowledged(false);
              }}
              keyboardType="decimal-pad"
              editable={!submitting && !checkout}
            />
          </Field>
          {validAmount && (
            <Text className="font-semibold">
              {t('promotion.totalWithTax', { amount: money.format(parsedAmount) })}
            </Text>
          )}
          <Checkbox
            label={t('promotion.declaration')}
            checked={politicalDeclaration}
            disabled={submitting || !!checkout}
            onCheckedChange={setPoliticalDeclaration}
          />
          <View className="flex-row items-start gap-2">
            <Checkbox
              accessibilityLabel={t('promotion.immediateStart', { terms: termsLabel })}
              checked={immediateStartAcknowledged}
              disabled={submitting || !!checkout || !review}
              onCheckedChange={setImmediateStartAcknowledged}
            />
            <Text className="flex-1">
              {beforeTerms}
              <Link
                href={OXY_BOOST_TERMS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline"
              >
                {termsLabel}
              </Link>
              {afterTerms}
            </Text>
          </View>
          <Text className="text-muted-foreground">{t('promotion.recipient')}</Text>
          <Text className="text-muted-foreground">{t('promotion.commercialNotice')}</Text>
          {reviewFailed ? (
            <View className="gap-2">
              <Text accessibilityRole="alert">{t('promotion.checkoutUnavailable')}</Text>
              <Button appearance="plain" onPress={reloadReview}>
                {t('common.retry')}
              </Button>
            </View>
          ) : (
            <Button
              onPress={startCheckout}
              loading={submitting || !review}
              disabled={
                !review || !politicalDeclaration || !immediateStartAcknowledged || !validAmount
              }
            >
              {t('promotion.continue')}
            </Button>
          )}
        </View>
      ) : (
        <View className="gap-2">
          {[
            ...new Set(
              reasons?.length ? reasons.map((reason) => REASON_KEYS[reason]) : [undefined],
            ),
          ].map((key) => (
            <Text key={key ?? 'unknown'}>
              {key ? t(key) : t('promotion.ineligible.unavailable')}
            </Text>
          ))}
          {rejection?.decisionId ? (
            <Text>{t('promotion.decisionReference', { reference: rejection.decisionId })}</Text>
          ) : null}
        </View>
      )}
      {status && <Text accessibilityRole="alert">{t(`promotion.${status}`)}</Text>}
      {checkout && checkoutOpen && (
        <PeableSheetCheckout
          source={checkout.source}
          expected={{
            amount: checkout.amountMinor,
            currency: checkout.currency,
            livemode: checkout.livemode,
          }}
          locale={i18n.language}
          presentation={{ merchant: 'Oxy Platforms, Inc.' }}
          onSettled={(settlement) => {
            setCheckout(undefined);
            setCheckoutOpen(false);
            setStatus(settlement === 'complete' ? 'paymentSubmitted' : 'checkoutFailed');
          }}
          onUnavailable={() => {
            setCheckout(undefined);
            setCheckoutOpen(false);
            setStatus('checkoutUnavailable');
          }}
          onClose={() => setCheckoutOpen(false)}
        />
      )}
    </View>
  );
}
