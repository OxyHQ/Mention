import { FormSkeleton } from '@/components/loading/ContentSkeleton';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Card } from '@oxy.so/bloom/card';
import { Chip } from '@oxy.so/bloom/chip';
import { Field } from '@oxy.so/bloom/field';
import { InputGroup, InputGroupAddon } from '@oxy.so/bloom/input-group';
import { useHardwareBack } from '@oxy.so/bloom/overlay/back';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView, useScreenBack } from '@oxy.so/bloom/screen';
import { TextField, TextFieldInput } from '@oxy.so/bloom/text-field';
import { Textarea } from '@oxy.so/bloom/textarea';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { logger } from '@oxy.so/core/logger';
import type { User } from '@oxy.so/core';
import { displayNameOrHandle } from '@/utils/displayName';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { jobsService, recordJobMetric } from '@/services/jobsService';
import { jobApplicationsService, getJobErrorMessage } from '@/services/jobApplicationsService';

/**
 * The Mention-native apply flow (OxyHQ/Mention#952) for a job whose
 * `applicationMode` is `'mention'` — `app/(app)/jobs/[id].tsx`'s Apply button
 * routes here. Two steps in one screen (`step` state), not two routes: "Before
 * submit, show exactly what will be shared" (issue #952) is a REVIEW of the
 * same values, not a second form, so keeping them in one component means the
 * summary can never drift from what the edit step actually holds.
 */
export default function JobApplyScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = String(id);
  const { t } = useTranslation();
  const { user, oxyServices, showBottomSheet } = useAuth();
  const back = useScreenBack();
  const focused = useIsFocused();
  const queryClient = useQueryClient();

  const jobQuery = useQuery({
    queryKey: viewerQueryKeys.jobDetail(user?.id, jobId),
    queryFn: () => jobsService.get(jobId),
    enabled: Boolean(jobId),
  });
  const job = jobQuery.data?.job;

  // One `apply_start` per job whose apply screen this mount actually opened.
  const startedJobIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!job || startedJobIdRef.current === job.id) return;
    startedJobIdRef.current = job.id;
    recordJobMetric(job.id, 'apply_start');
  }, [job]);

  const employerQuery = useQuery<User>({
    queryKey: viewerQueryKeys.jobEmployerProfile(user?.id, job?.employerOxyUserId),
    queryFn: () => oxyServices.users.get(job!.employerOxyUserId),
    enabled: Boolean(job?.employerOxyUserId),
  });
  const employerName = employerQuery.data
    ? displayNameOrHandle(employerQuery.data.name?.displayName, employerQuery.data.username)
    : t('jobs.apply.thisEmployer', { defaultValue: 'this employer' });

  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [displayName, setDisplayName] = useState(user?.name?.displayName ?? '');
  const [contactMethod, setContactMethod] = useState('');
  const [coverNote, setCoverNote] = useState('');
  const [portfolioLinkDraft, setPortfolioLinkDraft] = useState('');
  const [portfolioLinks, setPortfolioLinks] = useState<string[]>([]);
  const [resumeFileId, setResumeFileId] = useState<string | null>(null);
  const [resumeFileName, setResumeFileName] = useState<string | null>(null);

  const addPortfolioLink = useCallback(() => {
    const value = portfolioLinkDraft.trim();
    if (!value) return;
    setPortfolioLinks((prev) => (prev.includes(value) ? prev : [...prev, value]));
    setPortfolioLinkDraft('');
  }, [portfolioLinkDraft]);

  const removePortfolioLink = useCallback((value: string) => {
    setPortfolioLinks((prev) => prev.filter((link) => link !== value));
  }, []);

  const openResumePicker = useCallback(() => {
    // Same "Oxy file manager" bottom sheet every file attachment in this app
    // goes through (see `hooks/useMediaPicker.ts`, `BannerSection.tsx`) —
    // `disabledMimeTypes` excludes the media types, leaving documents (PDF,
    // Word, …) pickable.
    showBottomSheet?.({
      screen: 'FileManagement',
      props: {
        selectMode: true,
        multiSelect: false,
        disabledMimeTypes: ['image/', 'video/', 'audio/'],
        afterSelect: 'back',
        onSelect: async (file: { id: string; filename?: string }) => {
          setResumeFileId(file.id);
          setResumeFileName(
            file.filename ?? t('jobs.apply.resumeAttached', { defaultValue: 'Resume attached' }),
          );
        },
      },
    });
  }, [showBottomSheet, t]);

  const removeResume = useCallback(() => {
    setResumeFileId(null);
    setResumeFileName(null);
  }, []);

  const submitMutation = useMutation({
    mutationFn: () =>
      jobApplicationsService.submit(jobId, {
        displayName: displayName.trim() || undefined,
        contactMethod: contactMethod.trim() || undefined,
        coverNote: coverNote.trim() || undefined,
        portfolioLinks: portfolioLinks.length > 0 ? portfolioLinks : undefined,
        resumeFileId: resumeFileId ?? undefined,
      }),
    onSuccess: async () => {
      recordJobMetric(jobId, 'application_completed');
      await queryClient.invalidateQueries({ queryKey: viewerQueryKeys.jobDetail(user?.id, jobId) });
      toast(t('jobs.apply.submitted', { defaultValue: 'Application sent' }), { type: 'success' });
      router.replace(`/jobs/${jobId}`);
    },
    onError: (error) => {
      logger.error('[jobs/apply] Failed to submit application', error);
      toast(
        getJobErrorMessage(
          error,
          t('jobs.apply.failed', { defaultValue: 'Could not submit your application' }),
        ),
        { type: 'error' },
      );
    },
  });

  // Review is a local step. Yield Android Back to the stack on edit or while covered.
  const onBack = () => (step === 'review' ? setStep('edit') : back?.());
  useHardwareBack(focused && step === 'review' ? onBack : undefined);

  const header = (
    <PageHeader
      title={t('jobs.apply.title', { defaultValue: 'Apply' })}
      onBack={onBack}
      backLabel={t('common.back', { defaultValue: 'Back' })}
    />
  );

  if (jobQuery.isLoading) {
    return (
      <Screen header={header}>
        <ScreenScrollView>
          <FormSkeleton />
        </ScreenScrollView>
      </Screen>
    );
  }

  if (!job || job.applicationMode !== 'mention') {
    return (
      <Screen header={header}>
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-muted-foreground text-base text-center">
            {t('jobs.apply.unavailable', {
              defaultValue: 'This job cannot be applied to on Mention',
            })}
          </Text>
        </View>
      </Screen>
    );
  }

  // The backend refuses a submission on anything but a published job — same
  // rule shown here up front rather than let the reader fill out a form for a
  // request that will 400.
  if (job.status !== 'published') {
    return (
      <Screen header={header}>
        <View className="flex-1 items-center justify-center px-8">
          <Text className="text-muted-foreground text-base text-center">
            {t('jobs.apply.notAccepting', {
              defaultValue: 'This job is not currently accepting applications',
            })}
          </Text>
        </View>
      </Screen>
    );
  }

  if (step === 'review') {
    return (
      <Screen header={header}>
        <ScreenScrollView
          contentView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 64, paddingTop: 8 }}
        >
          <Text className="text-foreground text-lg font-bold mb-1">
            {t('jobs.apply.reviewTitle', { defaultValue: 'Review what you are sharing' })}
          </Text>
          <Text className="text-muted-foreground text-sm mb-4">
            {t('jobs.apply.reviewSubtitle', {
              defaultValue:
                'This is exactly what {{employer}} will see. Nothing else about your Mention account is shared.',
              employer: employerName,
            })}
          </Text>

          <Card appearance="outline" radius="radius-16" style={{ padding: 16, gap: 12 }}>
            <View>
              <Text className="text-xs text-muted-foreground font-primary">
                {t('jobs.apply.displayName', { defaultValue: 'Name' })}
              </Text>
              <Text className="text-foreground text-[15px]">
                {displayName.trim() ||
                  t('jobs.apply.notProvided', { defaultValue: 'Not provided' })}
              </Text>
            </View>
            <View>
              <Text className="text-xs text-muted-foreground font-primary">
                {t('jobs.apply.contactMethod', { defaultValue: 'Contact method' })}
              </Text>
              <Text className="text-foreground text-[15px]">
                {contactMethod.trim() ||
                  t('jobs.apply.notProvided', { defaultValue: 'Not provided' })}
              </Text>
            </View>
            <View>
              <Text className="text-xs text-muted-foreground font-primary">
                {t('jobs.apply.coverNote', { defaultValue: 'Cover note' })}
              </Text>
              <Text className="text-foreground text-[15px]">
                {coverNote.trim() || t('jobs.apply.notProvided', { defaultValue: 'Not provided' })}
              </Text>
            </View>
            <View>
              <Text className="text-xs text-muted-foreground font-primary">
                {t('jobs.apply.portfolio', { defaultValue: 'Portfolio links' })}
              </Text>
              {portfolioLinks.length > 0 ? (
                portfolioLinks.map((link) => (
                  <Text key={link} className="text-foreground text-[15px]">
                    {link}
                  </Text>
                ))
              ) : (
                <Text className="text-foreground text-[15px]">
                  {t('jobs.apply.notProvided', { defaultValue: 'Not provided' })}
                </Text>
              )}
            </View>
            <View>
              <Text className="text-xs text-muted-foreground font-primary">
                {t('jobs.apply.resume', { defaultValue: 'Resume' })}
              </Text>
              <Text className="text-foreground text-[15px]">
                {resumeFileName || t('jobs.apply.notProvided', { defaultValue: 'Not provided' })}
              </Text>
            </View>
          </Card>

          <View className="flex-row gap-3 mt-6">
            <Button
              appearance="subtle"
              tone="neutral"
              size="lg"
              style={{ flex: 1 }}
              onPress={() => setStep('edit')}
              disabled={submitMutation.isPending}
            >
              {t('jobs.apply.backToEdit', { defaultValue: 'Edit' })}
            </Button>
            <Button
              appearance="solid"
              tone="accent"
              size="lg"
              style={{ flex: 1 }}
              loading={submitMutation.isPending}
              onPress={() => submitMutation.mutate()}
            >
              {t('jobs.apply.submit', { defaultValue: 'Submit application' })}
            </Button>
          </View>
        </ScreenScrollView>
      </Screen>
    );
  }

  const canContinue = displayName.trim().length > 0 || contactMethod.trim().length > 0;

  return (
    <Screen header={header}>
      <ScreenScrollView
        contentView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 64, paddingTop: 8 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text className="text-foreground text-lg font-bold mb-1">{job.title}</Text>
        <Text className="text-muted-foreground text-sm mb-4">
          {t('jobs.apply.privacyNote', {
            defaultValue:
              'Only the fields you fill in here are shared with the employer — never your posts, follows, likes or DMs.',
          })}
        </Text>

        <View className="mt-1">
          <TextField>
            <TextFieldInput
              label={t('jobs.apply.displayName', { defaultValue: 'Name' })}
              value={displayName}
              onChangeText={setDisplayName}
              maxLength={200}
            />
          </TextField>
        </View>

        <View className="mt-3">
          <TextField>
            <TextFieldInput
              label={t('jobs.apply.contactMethod', {
                defaultValue: 'Contact method (email, etc.)',
              })}
              value={contactMethod}
              onChangeText={setContactMethod}
              maxLength={200}
            />
          </TextField>
        </View>

        <View className="mt-3">
          <Textarea
            accessibilityLabel={t('jobs.apply.coverNote', {
              defaultValue: 'Cover note (optional)',
            })}
            placeholder={t('jobs.apply.coverNote', { defaultValue: 'Cover note (optional)' })}
            value={coverNote}
            onChangeText={setCoverNote}
            rows={5}
          />
        </View>

        {/* Not a TagField: a link needs the URL keyboard and no auto-capitalisation,
            which TagField's caret does not take, and a comma is legal in a URL. */}
        <View className="mt-4">
          <Field label={t('jobs.apply.portfolio', { defaultValue: 'Portfolio links (optional)' })}>
            <InputGroup>
              <TextFieldInput
                label={t('jobs.apply.addLink', { defaultValue: 'Add a link' })}
                value={portfolioLinkDraft}
                onChangeText={setPortfolioLinkDraft}
                onSubmitEditing={addPortfolioLink}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="done"
              />
              <InputGroupAddon divider noPadding>
                <Button
                  appearance="plain"
                  tone="neutral"
                  size="sm"
                  onPress={addPortfolioLink}
                  disabled={!portfolioLinkDraft.trim()}
                >
                  {t('common.add', { defaultValue: 'Add' })}
                </Button>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          {portfolioLinks.length > 0 ? (
            <View className="flex-row flex-wrap gap-2 mt-2">
              {portfolioLinks.map((link) => (
                <Chip key={link} onClose={() => removePortfolioLink(link)}>
                  {link}
                </Chip>
              ))}
            </View>
          ) : null}
        </View>

        <Field
          label={t('jobs.apply.resume', { defaultValue: 'Resume (optional)' })}
          style={{ marginTop: 16 }}
        >
          {resumeFileName ? (
            <Card
              appearance="outline"
              radius="radius-16"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingHorizontal: 16,
                paddingVertical: 12,
              }}
            >
              <Text className="text-foreground text-[14px] flex-1" numberOfLines={1}>
                {resumeFileName}
              </Text>
              <Button appearance="plain" tone="neutral" size="sm" onPress={removeResume}>
                {t('common.remove', { defaultValue: 'Remove' })}
              </Button>
            </Card>
          ) : (
            <Button
              appearance="subtle"
              tone="neutral"
              size="md"
              onPress={openResumePicker}
              style={{ alignSelf: 'flex-start' }}
            >
              {t('jobs.apply.attachResume', { defaultValue: 'Attach a resume' })}
            </Button>
          )}
        </Field>

        <View className="mt-6">
          <Button
            appearance="solid"
            tone="accent"
            size="lg"
            disabled={!canContinue}
            onPress={() => setStep('review')}
          >
            {t('jobs.apply.review', { defaultValue: 'Review and submit' })}
          </Button>
        </View>
      </ScreenScrollView>
    </Screen>
  );
}
