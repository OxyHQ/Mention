import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { SettingsSelect } from '@oxy.so/bloom/settings-modal/select';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { Slider } from '@oxy.so/bloom/slider';
import { DEFAULT_FEED_SETTINGS, useFeedSettings, type FeedSettings } from '@/hooks/useFeedSettings';
import { confirmDialog } from '@/utils/alerts';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { useFeedbackHistory, useRecommendationFeedback } from '@/hooks/useRecommendationFeedback';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

const PRESETS = {
  mostRecent: {
    name: 'Most Recent',
    settings: {
      diversity: {
        enabled: false,
        sameAuthorPenalty: 1.0,
        sameTopicPenalty: 1.0,
      },
      recency: { halfLifeHours: 72, maxAgeHours: 336 },
      quality: { boostHighQuality: false },
    },
  },
  mostEngaged: {
    name: 'Most Engaged',
    settings: {
      diversity: {
        enabled: true,
        sameAuthorPenalty: 0.98,
        sameTopicPenalty: 0.98,
      },
      recency: { halfLifeHours: 12, maxAgeHours: 168 },
      quality: { boostHighQuality: true },
    },
  },
  balanced: {
    name: 'Balanced',
    settings: DEFAULT_FEED_SETTINGS,
  },
  diverse: {
    name: 'Diverse',
    settings: {
      diversity: {
        enabled: true,
        sameAuthorPenalty: 0.85,
        sameTopicPenalty: 0.8,
      },
      recency: { halfLifeHours: 24, maxAgeHours: 168 },
      quality: { boostHighQuality: true },
    },
  },
};

export default function FeedSettingsScreen() {
  const { t } = useTranslation();

  const { user, isPrivateApiPending, canUsePrivateApi } = useAuth();
  // Server state is the only state — every control below writes straight
  // through, so there is no draft to reconcile and no save button.
  const { settings, isLoading, isSaving, preview, save } = useFeedSettings();

  /** Merge a partial change onto the current settings. */
  const merged = useCallback(
    (updates: Partial<FeedSettings>): FeedSettings => ({
      ...settings,
      ...updates,
      following: { ...settings.following, ...updates.following },
      diversity: { ...settings.diversity, ...updates.diversity },
      recency: { ...settings.recency, ...updates.recency },
      quality: { ...settings.quality, ...updates.quality },
    }),
    [settings],
  );

  /** A discrete control (toggle, preset) — persist immediately. */
  const commit = useCallback(
    (updates: Partial<FeedSettings>) => {
      save(merged(updates));
    },
    [merged, save],
  );

  /**
   * A slider mid-drag. `onValueChange` fires every frame, so showing the value
   * and persisting it are separate: this only moves the displayed value, and the
   * matching `onSlidingComplete` persists once on release.
   */
  const previewChange = useCallback(
    (updates: Partial<FeedSettings>) => {
      preview(merged(updates));
    },
    [merged, preview],
  );

  const applyPreset = useCallback(
    (presetKey: keyof typeof PRESETS) => {
      const preset = PRESETS[presetKey];
      save({
        ...DEFAULT_FEED_SETTINGS,
        ...preset.settings,
        following: settings.following,
        diversity: {
          ...DEFAULT_FEED_SETTINGS.diversity,
          ...preset.settings.diversity,
        },
        recency: {
          ...DEFAULT_FEED_SETTINGS.recency,
          ...preset.settings.recency,
        },
        quality: {
          ...DEFAULT_FEED_SETTINGS.quality,
          ...preset.settings.quality,
        },
      });
    },
    [save, settings.following],
  );

  const resetToDefaults = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t('settings.feed.resetToDefaults'),
      message: t('settings.feed.resetToDefaultsMessage'),
      okText: t('common.reset'),
      cancelText: t('common.cancel'),
      destructive: true,
    });
    if (confirmed) {
      save(DEFAULT_FEED_SETTINGS);
    }
  }, [save, t]);

  if (isPrivateApiPending) return <SettingsSkeleton />;

  if (!canUsePrivateApi) {
    return (
      <View className="gap-4">
        <OxyAuthPrompt
          style={settingsStyles.authPrompt}
          label={t('settings.feed.signInRequired', {
            defaultValue: 'Sign in to customize your feed',
          })}
          description={t('settings.feed.signInRequiredDesc', {
            defaultValue: 'Tune the algorithm, diversity, and recency to your taste.',
          })}
        />
      </View>
    );
  }

  if (isLoading) {
    return (
      <View className="gap-4">
        <SettingsSkeleton />
      </View>
    );
  }

  return (
    <View className="gap-4">
      {isSaving ? <Loading variant="inline" size="sm" /> : null}
      <View className="gap-4">
        <SettingsSection label={t('settings.feed.following.title')}>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.feed.following.order')}
              description={t('settings.feed.following.description')}
              rightElement={
                <>
                  <SettingsSelect
                    label={t('settings.feed.following.order')}
                    value={settings.following.sort}
                    onChange={(sort) => commit({ following: { sort } })}
                    items={[
                      { value: 'chronological', label: t('settings.feed.following.chronological') },
                      { value: 'relevance', label: t('settings.feed.following.relevance') },
                    ]}
                  />
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>
        {/* Presets */}
        <SettingsSection label={t('settings.feed.presets.title')}>
          <GroupedSection>
            {(Object.keys(PRESETS) as (keyof typeof PRESETS)[]).map((key) => (
              <GroupedSectionItem
                wrapControl
                title={PRESETS[key].name}
                description={t(`settings.feed.presets.${key}Desc`)}
                key={key}
                rightElement={
                  <>
                    <Button
                      size="sm"
                      appearance="subtle"
                      tone="neutral"
                      onPress={() => applyPreset(key)}
                      accessibilityLabel={PRESETS[key].name}
                    >
                      {t('common.open', { defaultValue: 'Open' })}
                    </Button>
                  </>
                }
              />
            ))}
          </GroupedSection>
        </SettingsSection>

        {/* Diversity */}
        <SettingsSection label={t('settings.feed.diversity.title')}>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.feed.diversity.enabled')}
              description={t('settings.feed.diversity.enabledDesc')}
              rightElement={
                <>
                  {
                    <Switch
                      checked={settings.diversity.enabled}
                      onCheckedChange={(value) =>
                        commit({
                          diversity: { ...settings.diversity, enabled: value },
                        })
                      }
                      accessibilityLabel={t('settings.feed.diversity.enabled')}
                    />
                  }
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>

        {settings.diversity.enabled && (
          <View className="py-3 gap-4">
            <View>
              <Slider
                value={settings.diversity.sameAuthorPenalty}
                onValueChange={(value) =>
                  previewChange({
                    diversity: {
                      ...settings.diversity,
                      sameAuthorPenalty: value,
                    },
                  })
                }
                onSlidingComplete={(value) =>
                  commit({
                    diversity: {
                      ...settings.diversity,
                      sameAuthorPenalty: value,
                    },
                  })
                }
                min={0.5}
                max={1.0}
                step={0.01}
                label={t('settings.feed.diversity.sameAuthorPenalty')}
                formatValue={(v) => v.toFixed(2)}
              />
              <Text className="text-xs mt-1 text-muted-foreground">
                {t('settings.feed.diversity.sameAuthorPenaltyDesc')}
              </Text>
            </View>
            <View>
              <Slider
                value={settings.diversity.sameTopicPenalty}
                onValueChange={(value) =>
                  previewChange({
                    diversity: {
                      ...settings.diversity,
                      sameTopicPenalty: value,
                    },
                  })
                }
                onSlidingComplete={(value) =>
                  commit({
                    diversity: {
                      ...settings.diversity,
                      sameTopicPenalty: value,
                    },
                  })
                }
                min={0.5}
                max={1.0}
                step={0.01}
                label={t('settings.feed.diversity.sameTopicPenalty')}
                formatValue={(v) => v.toFixed(2)}
              />
              <Text className="text-xs mt-1 text-muted-foreground">
                {t('settings.feed.diversity.sameTopicPenaltyDesc')}
              </Text>
            </View>
          </View>
        )}

        {/* Recency */}
        <SettingsSection label={t('settings.feed.recency.title')}>
          <GroupedSection>
            <View className="py-3 gap-4">
              <View>
                <Slider
                  value={settings.recency.halfLifeHours}
                  onValueChange={(value) =>
                    previewChange({
                      recency: {
                        ...settings.recency,
                        halfLifeHours: Math.round(value),
                      },
                    })
                  }
                  onSlidingComplete={(value) =>
                    commit({
                      recency: {
                        ...settings.recency,
                        halfLifeHours: Math.round(value),
                      },
                    })
                  }
                  min={6}
                  max={72}
                  step={1}
                  label={t('settings.feed.recency.halfLifeHours')}
                  formatValue={(v) => `${Math.round(v)} ${t('settings.feed.recency.hours')}`}
                />
                <Text className="text-xs mt-1 text-muted-foreground">
                  {t('settings.feed.recency.halfLifeHoursDesc')}
                </Text>
              </View>
              <View>
                <Slider
                  value={settings.recency.maxAgeHours}
                  onValueChange={(value) =>
                    previewChange({
                      recency: {
                        ...settings.recency,
                        maxAgeHours: Math.round(value),
                      },
                    })
                  }
                  onSlidingComplete={(value) =>
                    commit({
                      recency: {
                        ...settings.recency,
                        maxAgeHours: Math.round(value),
                      },
                    })
                  }
                  min={24}
                  max={336}
                  step={24}
                  label={t('settings.feed.recency.maxAgeHours')}
                  formatValue={(v) => `${Math.round(v / 24)} ${t('settings.feed.recency.days')}`}
                />
                <Text className="text-xs mt-1 text-muted-foreground">
                  {t('settings.feed.recency.maxAgeHoursDesc')}
                </Text>
              </View>
            </View>
          </GroupedSection>
        </SettingsSection>

        {/* Quality */}
        <SettingsSection label={t('settings.feed.quality.title')}>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.feed.quality.boostHighQuality')}
              description={t('settings.feed.quality.boostHighQualityDesc')}
              rightElement={
                <>
                  {
                    <Switch
                      checked={settings.quality.boostHighQuality}
                      onCheckedChange={(value) =>
                        commit({
                          quality: { ...settings.quality, boostHighQuality: value },
                        })
                      }
                      accessibilityLabel={t('settings.feed.quality.boostHighQuality')}
                    />
                  }
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>

        {user?.id ? <RecommendationHistory key={user.id} viewer={user.id} /> : null}

        {/* Reset */}
        <SettingsSection>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.feed.resetToDefaults')}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="danger"
                    onPress={resetToDefaults}
                    accessibilityLabel={t('settings.feed.resetToDefaults')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>
      </View>
    </View>
  );
}

/** History survives the server switching new feedback off. A withdrawn or
 * private post has no hydrated body but the reader can still undo its entry. */
function RecommendationHistory({ viewer }: { viewer: string }) {
  const { t } = useTranslation();
  const history = useFeedbackHistory(viewer);
  const { undo } = useRecommendationFeedback(viewer);
  const [undoing, setUndoing] = useState<string | null>(null);
  const entries = history.data?.pages.flatMap((page) => page.items) ?? [];
  if (!entries.length && !history.isError) return null;
  const undoLabel = t('postActions.lessLikeThisUndo');
  return (
    <SettingsSection label={t('feed.tuning.lessLikeThis.title')}>
      <GroupedSection>
        {entries.map(({ postId, post }) => {
          const title =
            post?.user.name?.displayName ||
            post?.user.username ||
            t('feed.tuning.lessLikeThis.unavailable');
          const excerpt = post?.metadata.isSensitive
            ? t('post.sensitiveContent')
            : post?.metadata.spoilerText?.trim() || post?.content.text;
          return (
            <GroupedSectionItem
              key={postId}
              wrapControl
              title={title}
              description={excerpt}
              rightElement={
                <Button
                  size="sm"
                  appearance="subtle"
                  disabled={undoing !== null}
                  accessibilityLabel={`${undoLabel} · ${title}`}
                  onPress={async () => {
                    setUndoing(postId);
                    try {
                      await undo(postId);
                    } finally {
                      setUndoing(null);
                    }
                  }}
                >
                  {undoing === postId ? <Loading variant="inline" size="sm" /> : undoLabel}
                </Button>
              }
            />
          );
        })}
        {history.isError ? (
          <GroupedSectionItem
            wrapControl
            title={t('feed.tuning.lessLikeThis.loadFailed')}
            rightElement={
              <Button
                size="sm"
                appearance="subtle"
                onPress={() =>
                  history.isFetchNextPageError ? history.fetchNextPage() : history.refetch()
                }
              >
                {t('common.retry')}
              </Button>
            }
          />
        ) : history.hasNextPage ? (
          <Button
            appearance="plain"
            disabled={history.isFetchingNextPage}
            onPress={() => history.fetchNextPage()}
          >
            {t('common.loadMore')}
          </Button>
        ) : null}
      </GroupedSection>
    </SettingsSection>
  );
}
