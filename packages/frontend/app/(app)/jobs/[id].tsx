import { EmptyState } from '@/components/common/EmptyState.bloom';
import { tokens } from '@oxy.so/bloom/styles';
import { DetailSkeleton } from '@/components/loading/ContentSkeleton';
import { Suspense, lazy, useCallback, useEffect, useRef } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Badge } from '@oxy.so/bloom/badge';
import { Button } from '@oxy.so/bloom/button';
import { Chip } from '@oxy.so/bloom/chip';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { getNormalizedUserHandle, type User } from '@oxy.so/core';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import type { MentionJobStatus } from '@mention/shared-types';
import { displayNameOrHandle } from '@/utils/displayName';
import { openExternalLink } from '@/utils/openExternalLink';
import { shareLink } from '@/utils/shareLink';
import { jobsService, recordJobMetric } from '@/services/jobsService';
import { reportService } from '@/services/reportService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { presentSheet } from '@/utils/sheet';
import { useJobVocabulary } from '@/utils/jobVocabulary';
import { toElement } from '@oxy.so/bloom-language/core';

const ReportModal = lazy(() =>
  import('@/components/report/ReportModal.bloom').then((m) => ({
    default: (
      props: Parameters<typeof m.ReportModal> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof m.ReportModal>[number]>,
    ) =>
      toElement((m.ReportModal as (...args: unknown[]) => ReturnType<typeof m.ReportModal>)(props)),
  })),
);

const WORKPLACE_LABELS: Record<string, string> = {
  onsite: 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

const EMPLOYMENT_LABELS: Record<string, string> = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  temporary: 'Temporary',
  internship: 'Internship',
  other: 'Other',
};

const STATUS_TONE: Record<
  MentionJobStatus,
  'default' | 'primary' | 'success' | 'warning' | 'error' | 'info'
> = {
  draft: 'default',
  published: 'success',
  paused: 'warning',
  closed: 'error',
  expired: 'error',
};

function formatSalary(
  salary: { min?: number; max?: number; currency: string; interval: string } | undefined,
): string | null {
  if (!salary) return null;
  const amount =
    salary.min !== undefined && salary.max !== undefined
      ? `${salary.min.toLocaleString()}–${salary.max.toLocaleString()}`
      : salary.min !== undefined
        ? `${salary.min.toLocaleString()}+`
        : salary.max !== undefined
          ? `Up to ${salary.max.toLocaleString()}`
          : null;
  if (!amount) return null;
  return `${salary.currency} ${amount} / ${salary.interval}`;
}

/**
 * The canonical public job page (`GET /jobs/:id`, id or slug). Accessible to
 * anyone — the backend gates what a non-operator may see, this screen just
 * renders what it gets back.
 */
export default function JobDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const idOrSlug = String(id);
  const { t } = useTranslation();
  const { user, oxyServices } = useAuth();
  const vocabulary = useJobVocabulary();

  const jobQuery = useQuery({
    queryKey: viewerQueryKeys.jobDetail(user?.id, idOrSlug),
    queryFn: () => jobsService.get(idOrSlug),
    enabled: Boolean(idOrSlug),
  });

  const job = jobQuery.data?.job;

  // One `view` per job actually shown, not per render/re-fetch — the ref
  // tracks which job id this mount has already recorded.
  const viewedJobIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!job || viewedJobIdRef.current === job.id) return;
    viewedJobIdRef.current = job.id;
    recordJobMetric(job.id, 'view');
  }, [job]);

  const employerQuery = useQuery<User>({
    queryKey: viewerQueryKeys.jobEmployerProfile(user?.id, job?.employerOxyUserId),
    queryFn: () => oxyServices.users.get(job!.employerOxyUserId),
    enabled: Boolean(job?.employerOxyUserId),
  });

  const openEmployer = useCallback(() => {
    const handle = employerQuery.data ? getNormalizedUserHandle(employerQuery.data) : null;
    if (handle) router.push(`/@${handle}`);
  }, [employerQuery.data, router]);

  const applyExternally = useCallback(() => {
    if (!job?.externalApplyUrl) return;
    recordJobMetric(job.id, 'external_apply_click');
    void openExternalLink(job.externalApplyUrl);
  }, [job]);

  const share = useCallback(() => {
    if (!job) return;
    // TODO(#952): once the composer exposes a job-attachment entry point,
    // route here instead (`/compose?attachJobId=${job.id}`) so sharing a job
    // posts it as a native Mention job attachment rather than a plain link.
    void shareLink({
      title: job.title,
      url: job.canonicalUrl,
      copiedToast: t('jobs.detail.linkCopied', { defaultValue: 'Link copied' }),
      errorToast: t('jobs.detail.shareFailed', { defaultValue: 'Could not share this job' }),
    });
  }, [job, t]);

  /**
   * This page renders only a Mention-OWNED job, so its report affordance goes
   * through the app's EXISTING generic report mechanism
   * (`reportedType: 'job'`, `reportedId: <mention job id>`) — the same
   * `ReportModal` a post/user/room already uses — rather than a new UI.
   * `jobApplicationsService.reportExternalJob` is a DIFFERENT endpoint for a
   * DIFFERENT case: a Clarity-only listing that is not this app's own
   * (`components/Jobs/JobDiscoveryResultCard.tsx`'s report action).
   */
  const openReport = useCallback(() => {
    if (!job) return;
    void presentSheet((surface) => (
      <Suspense fallback={null}>
        <ReportModal
          visible
          onClose={() => surface.dismiss()}
          onSubmit={async (categories, details) => {
            const success = await reportService.reportJob(job.id, categories, details);
            toast(
              success
                ? t('jobs.detail.reportSubmitted', {
                    defaultValue: 'Thanks — this listing has been reported',
                  })
                : t('jobs.detail.reportFailed', { defaultValue: 'Could not submit this report' }),
              { type: success ? 'success' : 'error' },
            );
          }}
        />
      </Suspense>
    ));
  }, [job, t]);

  const header = (
    <PageHeader
      title={t('jobs.detail.title', { defaultValue: 'Job' })}
      backLabel={t('common.back', { defaultValue: 'Back' })}
    />
  );

  if (jobQuery.isLoading) {
    return (
      <Screen header={header}>
        <ScreenScrollView>
          <DetailSkeleton />
        </ScreenScrollView>
      </Screen>
    );
  }

  if (jobQuery.isError || !job) {
    return (
      <Screen header={header}>
        <View className="flex-1 items-center justify-center gap-3 px-8">
          {toElement(EmptyState({ illustration: 'notFound', title: t('jobs.detail.notFound') }))}
        </View>
      </Screen>
    );
  }

  const isPublished = job.status === 'published';
  const employerName = employerQuery.data
    ? displayNameOrHandle(employerQuery.data.name?.displayName, employerQuery.data.username)
    : job.employerOxyUserId;

  const salaryLabel = formatSalary(job.salary);
  const badges = [
    job.location ? vocabulary.formatJobLocation(job.location) : undefined,
    job.workplaceType ? WORKPLACE_LABELS[job.workplaceType] : undefined,
    job.employmentType ? EMPLOYMENT_LABELS[job.employmentType] : undefined,
  ].filter((value): value is string => Boolean(value));

  return (
    <Screen header={header}>
      <ScreenScrollView
        contentView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 64, paddingTop: 8 }}
      >
        {!isPublished ? (
          <View className="flex-row items-center">
            <Badge
              content={job.status}
              color={STATUS_TONE[job.status]}
              variant="subtle"
              size="sm"
            />
          </View>
        ) : null}

        <Text className="text-foreground text-2xl font-bold mt-2">{job.title}</Text>

        <View className="flex-row items-center gap-2 mt-2">
          <Avatar source={employerQuery.data?.avatar} size={28} variant={MEDIA_VARIANT_AVATAR} />
          <Text className="text-primary text-[15px] font-semibold" onPress={openEmployer}>
            {employerName}
          </Text>
        </View>

        {badges.length > 0 ? (
          <View className="flex-row flex-wrap gap-2 mt-3">
            {badges.map((label) => (
              <Badge key={label} content={label} color="default" variant="outlined" size="sm" />
            ))}
          </View>
        ) : null}

        {salaryLabel ? (
          <Text className="text-foreground text-base font-semibold mt-3">{salaryLabel}</Text>
        ) : null}

        <Text className="text-foreground text-[15px] leading-6 mt-4">{job.description}</Text>

        {job.skills.length > 0 ? (
          <View className="mt-4">
            <Text className="text-sm text-muted-foreground mb-1.5 font-primary">
              {t('jobs.detail.skills', { defaultValue: 'Skills' })}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {job.skills.map((skill) => (
                <Chip key={skill}>{skill}</Chip>
              ))}
            </View>
          </View>
        ) : null}

        <View className="flex-row gap-3 mt-6">
          {job.applicationMode === 'external' ? (
            <Button
              appearance="solid"
              tone="accent"
              size="lg"
              style={{ flex: 1 }}
              onPress={applyExternally}
              disabled={!job.externalApplyUrl}
            >
              {t('jobs.detail.apply', { defaultValue: 'Apply' })}
            </Button>
          ) : (
            <Button
              appearance="solid"
              tone="accent"
              size="lg"
              style={{ flex: 1 }}
              disabled={!isPublished}
              onPress={() => router.push(`/jobs/${job.id}/apply`)}
            >
              {t('jobs.detail.applyOnMention', { defaultValue: 'Apply on Mention' })}
            </Button>
          )}
          <Button appearance="subtle" tone="neutral" size="lg" onPress={share}>
            {t('jobs.detail.share', { defaultValue: 'Share' })}
          </Button>
        </View>

        <TouchableOpacity
          onPress={openReport}
          className="mt-4 self-center"
          hitSlop={tokens.hitSlop.md}
        >
          <Text className="text-muted-foreground text-xs">
            {t('jobs.detail.report', { defaultValue: 'Report this listing' })}
          </Text>
        </TouchableOpacity>
      </ScreenScrollView>
    </Screen>
  );
}
