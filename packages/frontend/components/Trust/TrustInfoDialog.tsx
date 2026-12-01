import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import type { ReputationRule } from '@oxy.so/contracts';
import { reputationCategoryLabel } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { Dialog, useDialogControl, useDialogFrame } from '@oxy.so/bloom/dialog';
import { IllustrationSlot, lazyIllustration } from '@/assets/illustrations/ThemedIllustration';
import { TrustBadge } from '@oxy.so/bloom/trust-badge';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';

import { Button as LButton, Embed, HStack, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';

export interface TrustInfoOptions {
  /** The score (0-100) of the account whose badge was pressed; shown as "this account". */
  score?: number;
}

/** Sample percentages, drawn once each so the grey-to-blue scale of the badge can be seen. */
const SAMPLE_SCORES = [10, 40, 70, 100] as const;

const STEPS: readonly {
  title: string;
  body: readonly string[];
  Illustration: ReturnType<typeof lazyIllustration>;
}[] = [
  {
    title: 'trust.explainer.title',
    body: ['trust.explainer.meaning', 'trust.explainer.notForSale'],
    Illustration: lazyIllustration(
      () => import('@/assets/illustrations/trust/trust-meaning.svg.json'),
    ),
  },
  {
    title: 'profile.about.trustScore',
    body: ['trust.explainer.scale', 'trust.explainer.noBadge'],
    Illustration: lazyIllustration(
      () => import('@/assets/illustrations/trust/trust-levels.svg.json'),
    ),
  },
  {
    title: 'trust.explainer.earnTitle',
    body: ['trust.explainer.yourScore'],
    Illustration: lazyIllustration(
      () => import('@/assets/illustrations/trust/trust-earning.svg.json'),
    ),
  },
];

let globalShowTrustInfo: ((options: TrustInfoOptions) => void) | null = null;

/**
 * Open the trust badge explainer from anywhere. Routed to the single
 * `TrustInfoDialogProvider` host mounted in the providers tree, so the badge
 * instances a screen draws share ONE dialog. No-ops if the host isn't mounted.
 */
export function showTrustInfo(options: TrustInfoOptions = {}) {
  globalShowTrustInfo?.(options);
}

/**
 * Single global host for the trust badge explainer. Mount once near the app root
 * (see `AppProviders`).
 *
 * BOOT-SAFETY (critical): mounted eagerly at app boot, before the async i18n init
 * effect has run, so it must NOT call a suspenseful hook (`useTranslation` throws
 * a promise while i18n initializes, which would discard the root render and
 * deadlock the app on a blank screen). It owns ONLY the request store and
 * renders NOTHING until `showTrustInfo` is called; everything translated or
 * dialog-dependent lives in `TrustInfoDialogContent`, mounted on demand.
 */
export function TrustInfoDialogProvider() {
  const [options, setOptions] = useState<TrustInfoOptions | null>(null);

  useEffect(() => {
    globalShowTrustInfo = (opts) => {
      setOptions(opts);
    };
    return () => {
      globalShowTrustInfo = null;
    };
  }, []);

  const handleClose = useCallback(() => {
    setOptions(null);
  }, []);

  if (!options) return null;

  return <TrustInfoDialogContent options={options} onClose={handleClose} />;
}

/** The rules that EARN reputation, grouped by Oxy's own categories, in server order. */
function earningRulesByCategory(rules: readonly ReputationRule[]) {
  const groups = new Map<ReputationRule['category'], ReputationRule[]>();
  for (const rule of rules) {
    if (rule.points <= 0) continue;
    const group = groups.get(rule.category);
    if (group) group.push(rule);
    else groups.set(rule.category, [rule]);
  }
  return [...groups];
}

function TrustInfoDialogContent({
  options,
  onClose,
}: {
  options: TrustInfoOptions;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const control = useDialogControl();

  useEffect(() => {
    control.open();
  }, [control]);

  return (
    <Dialog
      control={control}
      onClose={onClose}
      placement={{ base: 'bottom', md: 'center' }}
      label={t('trust.explainer.title')}
    >
      <TrustInfoSteps score={options.score} onDone={control.close} />
    </Dialog>
  );
}

function TrustInfoSteps({ score, onDone }: { score?: number; onDone: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const { title, body, Illustration } = STEPS[step];
  const isFirstStep = step === 0;
  const isLastStep = step === STEPS.length - 1;
  const showsScale = step === 1;

  useDialogFrame({ key: title });

  return (
    <>
      {toElement(VStack(Embed(<IllustrationSlot art={Illustration} size={168} />), LText(t(title)).foreground('foreground').textAlign('center').font('title-2').weight('semibold'), showsScale ? VStack(HStack(Embed(SAMPLE_SCORES.map((sample) => (
        toElement(VStack(Embed(<TrustBadge score={sample} size="lg" />), LText(`${sample}%`).foreground('muted').font('14').leading('20px')).align('center').spacing('xs'), sample)
      )))).align('center').spacing('md'), score ? LText(t('trust.explainer.thisAccount', { score })).foreground('foreground').font('16').leading('normal').weight('semibold').textAlign('center') : null).align('center').spacing('md') : null, Embed(body.map((key) => (
        toElement(LText(t(key)).foreground('muted').font('16').leading('24px').textAlign('center'), key)
      )))).padding('vertical', 'lg').align('center').spacing('lg'))}
      <TrustEarningRules visible={isLastStep} />
      <View aria-hidden className="flex-row items-center justify-center gap-2 py-4">
        {STEPS.map((entry, index) => (
          toElement(VStack().frame({ width: 'sm', height: 'sm' }).corner('infinite').when(index === step, (v) => v.background('primary')).when(!(index === step), (v) => v.background('border')), entry.title)
        ))}
      </View>
      {toElement(HStack(LButton(LText(t(isFirstStep ? 'common.cancel' : 'common.back'))).style('plain').tint('neutral').size('lg').onPress(isFirstStep ? onDone : () => setStep(step - 1)).shrink('normal'), LButton(LText(t(isLastStep ? 'trust.explainer.done' : 'welcome.next'))).style('solid').tint('accent').size('lg').onPress(isLastStep ? onDone : () => setStep(step + 1)).grow()).align('center').spacing('md'))}
    </>
  );
}

function TrustEarningRules({ visible }: { visible: boolean }) {
  const { i18n } = useTranslation();
  const { oxyServices } = useAuth();
  // The numbers live on Oxy and change with its rules, so they are read, never
  // written down here. A failed read just leaves the section out: the explainer
  // is complete without it.
  const { data: rules } = useQuery({
    queryKey: publicQueryKeys.reputationRules(),
    queryFn: () => oxyServices.reputation.rules(),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const groups = rules ? earningRulesByCategory(rules) : [];

  if (!visible || groups.length === 0) return null;

  return toElement(VStack(Embed(groups.map(([category, categoryRules]) => (
    toElement(VStack(LText(reputationCategoryLabel(i18n.language, category)).foreground('foreground').font('14').leading('20px').weight('semibold'), Embed(categoryRules.map((rule) => (
      toElement(HStack(LText(rule.description).foreground('muted').flex('1').font('14').leading('20px'), LText(`+${rule.points}`).foreground('foreground').font('14').leading('20px').weight('semibold')).spacing('md'), rule.actionType)
    )))).spacing('xs'), category)
  )))).spacing('md'));
}
