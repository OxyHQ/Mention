import type { ReactNode } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Card } from '@oxy.so/bloom/card';
import { OxyCheckboxCircleFill } from '@oxy.so/bloom/icons/OxyCheckboxCircleFill';
import { OxyTime } from '@oxy.so/bloom/icons/OxyTime';
import { Loading } from '@oxy.so/bloom/loading';
import { ScreenScrollView } from '@oxy.so/bloom/screen';
import { useTheme } from '@oxy.so/bloom/theme';
import { EmptyState } from '@/components/common/EmptyState';
import { openExternalLink } from '@/utils/openExternalLink';
import { offer, timeline, webLink, type Decision } from './decision';
import { AppealForm, CounterNoticeForm } from './DecisionForms';
import { useDecision } from './useDecision';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card appearance="outline" radius="panel" style={{ padding: 16, gap: 12 }}>
      <Text accessibilityRole="header" className="text-foreground text-lg font-bold">
        {title}
      </Text>
      {children}
    </Card>
  );
}

function Summary({ page, date }: { page: Decision; date: (value: string) => string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const s = page.statement;
  const scope = s.territorialScope?.join(', ');
  return (
    <>
      <Section
        title={t(`moderation.appeal.restriction.${s.restrictionType}`, {
          defaultValue: t('moderation.appeal.restriction.other'),
        })}
      >
        {s.contentSummary ? <Text className="text-foreground">{s.contentSummary}</Text> : null}
        <Text className="text-muted-foreground text-sm" selectable>
          {t('moderation.appeal.reference', { reference: s.reference })}
        </Text>
      </Section>
      <Section title={t('moderation.appeal.why')}>
        <Text className="text-foreground font-semibold">
          {s.ground.kind === 'illegal_content'
            ? t('moderation.appeal.ground.illegal')
            : t('moderation.appeal.ground.terms')}
        </Text>
        {s.ground.legal ? <Text className="text-foreground">{s.ground.legal}</Text> : null}
        {s.ground.terms ? <Text className="text-foreground">{s.ground.terms}</Text> : null}
        {s.facts ? <Text className="text-muted-foreground">{s.facts}</Text> : null}
      </Section>
      <Section title={t('moderation.appeal.how')}>
        <Text className="text-foreground font-semibold">
          {t(`moderation.appeal.decision.${s.decisionBasis}`)}
        </Text>
        {s.detectionAutomated ? (
          <Text className="text-muted-foreground">{t('moderation.appeal.detectionAutomated')}</Text>
        ) : null}
        {s.decisionAutomated ? (
          <Text className="text-muted-foreground">{t('moderation.appeal.decisionAutomated')}</Text>
        ) : null}
      </Section>
      <Section title={t('moderation.appeal.scopeTitle')}>
        <Text className="text-foreground">
          {scope
            ? t('moderation.appeal.scope.countries', { countries: scope })
            : t('moderation.appeal.scope.worldwide')}
        </Text>
        <Text className="text-muted-foreground">
          {t('moderation.appeal.since', { date: date(s.effectiveAt) })}
          {'. '}
          {s.expiresAt
            ? t('moderation.appeal.until', { date: date(s.expiresAt) })
            : t('moderation.appeal.noEnd')}
        </Text>
      </Section>
      <Section title={t('moderation.appeal.timelineTitle')}>
        {timeline(page).map((item) => {
          const scheduled = item.kind === 'scheduled';
          const Icon = scheduled ? OxyTime : OxyCheckboxCircleFill;
          const day = item.date ? date(item.date) : null;
          return (
            <View key={item.id ?? item.kind} className="flex-row items-start gap-3">
              <Icon width={18} height={18} fill={colors.textSecondary} />
              <View className="flex-1 gap-1">
                <Text className="text-foreground">
                  {t(`moderation.appeal.timeline.${item.kind}`, { date: day })}
                </Text>
                {day && !scheduled ? (
                  <Text className="text-muted-foreground text-sm">{day}</Text>
                ) : null}
              </View>
            </View>
          );
        })}
      </Section>
    </>
  );
}

function Redress({ page, isCurrent }: { page: Decision; isCurrent: () => boolean }) {
  const { t } = useTranslation();
  const only = page.action === 'redress_only';
  const { redress } = page.statement;
  const entry = redress.find((option) => option.kind === 'authority');
  const authority = entry?.authority || t('moderation.appeal.theAuthority');
  return (
    <>
      {only ? (
        <Section title={t('moderation.appeal.notAppealable')}>
          <Text className="text-foreground">
            {entry?.memberState
              ? t('moderation.appeal.redressOnlyState', { authority, state: entry.memberState })
              : t('moderation.appeal.redressOnly', { authority })}
          </Text>
          <Text className="text-muted-foreground">{t('moderation.appeal.redressWhere')}</Text>
        </Section>
      ) : null}
      {redress.length ? (
        <Section
          title={only ? t('moderation.appeal.redressTitle') : t('moderation.appeal.otherWays')}
        >
          {redress.map((option) => {
            const url = webLink(option.url);
            return (
              <View
                key={JSON.stringify([option.kind, option.text, option.authority, option.url])}
                className="gap-2"
              >
                {option.authority ? (
                  <Text className="text-foreground font-semibold">
                    {option.authority}
                    {option.memberState ? ` (${option.memberState})` : ''}
                  </Text>
                ) : null}
                <Text className="text-foreground">{option.text}</Text>
                {url ? (
                  <Button
                    appearance="outline"
                    tone="accent"
                    accessibilityLabel={`${t('moderation.appeal.openLink')} ${option.authority || option.text}`}
                    onPress={() => {
                      if (isCurrent()) void openExternalLink(url);
                    }}
                  >
                    {t('moderation.appeal.openLink')}
                  </Button>
                ) : null}
              </View>
            );
          })}
        </Section>
      ) : null}
    </>
  );
}

export default function AppealReview({ isCurrent, id }: { isCurrent: () => boolean; id: string }) {
  const { t, i18n } = useTranslation();
  const { state, pending, refresh, submit, now } = useDecision(id, isCurrent);
  if (state === 'loading') return <Loading accessibilityLabel={t('common.loading')} />;
  if (state === 'missing')
    return (
      <EmptyState
        title={t('moderation.appeal.notFound')}
        subtitle={t('moderation.appeal.notFoundDesc')}
      />
    );
  if (state === 'offline')
    return (
      <EmptyState
        title={t('moderation.appeal.loadFailed')}
        action={{ label: t('common.retry'), onPress: refresh }}
      />
    );

  const format = new Intl.DateTimeFormat(i18n.resolvedLanguage || i18n.language, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const date = (value: string) =>
    Number.isFinite(Date.parse(value)) ? format.format(Date.parse(value)) : value;
  const { page, feedback, fields } = state;
  const { appeal, counterNotice: notice, statement } = page;
  const mode = offer(page, now);
  const { deadlineAt } = statement.contest;
  const message = !feedback
    ? undefined
    : feedback === 'noticeInvalid'
      ? t('moderation.appeal.counter.error.invalid')
      : feedback === 'noticeFailed'
        ? t('moderation.appeal.counter.error.generic')
        : feedback === 'noticeSent'
          ? t('moderation.appeal.counter.sent')
          : feedback === 'sent'
            ? t('moderation.appeal.sent')
            : t(`moderation.appeal.error.${feedback}`);
  const form = { busy: pending !== null, sending: pending === 'send', feedback: message, submit };
  return (
    <ScreenScrollView
      contentView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, paddingBottom: 56, gap: 12 }}
      refreshControl={<RefreshControl refreshing={pending === 'read'} onRefresh={refresh} />}
    >
      <Summary page={page} date={date} />
      {mode === 'appeal' ? (
        <Section title={t('moderation.appeal.form.title')}>
          <AppealForm {...form} deadline={deadlineAt ? date(deadlineAt) : undefined} />
        </Section>
      ) : mode === 'notice' && notice?.claimReference ? (
        <Section title={t('moderation.appeal.counter.title')}>
          <CounterNoticeForm
            key={notice.claimReference}
            {...form}
            reference={notice.claimReference}
            rejected={fields}
          />
        </Section>
      ) : mode === 'closed' || message ? (
        <Text className="text-foreground font-semibold" accessibilityLiveRegion="polite">
          {mode === 'closed' ? t('moderation.appeal.error.closed') : message}
        </Text>
      ) : null}
      {mode === 'appealStatus' && appeal ? (
        <Section title={t('moderation.appeal.statusTitle')}>
          <Text className="text-foreground font-semibold">
            {t(
              `moderation.appeal.status.${appeal.status === 'open' ? 'open' : (appeal.outcome ?? 'inconclusive')}`,
            )}
          </Text>
          <Text className="text-muted-foreground">
            {t('moderation.appeal.filedOn', { date: date(appeal.filedAt) })}
          </Text>
        </Section>
      ) : null}
      {mode === 'noticeStatus' && notice ? (
        <Section title={t('moderation.appeal.counter.statusTitle')}>
          <Text className="text-foreground font-semibold">
            {t(
              `moderation.appeal.counter.state.${notice.state === 'suit_filed' ? 'suit' : notice.state}`,
            )}
          </Text>
          {notice.state === 'filed' ? (
            <Text className="text-muted-foreground">
              {notice.reinstateAt
                ? t('moderation.appeal.counter.scheduled', { date: date(notice.reinstateAt) })
                : t('moderation.appeal.counter.timing')}
            </Text>
          ) : null}
        </Section>
      ) : null}
      <Redress page={page} isCurrent={isCurrent} />
      <Button
        appearance="outline"
        disabled={!!pending}
        loading={pending === 'read'}
        onPress={refresh}
      >
        {t('header.refresh')}
      </Button>
    </ScreenScrollView>
  );
}
