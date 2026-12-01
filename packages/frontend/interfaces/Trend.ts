/**
 * A trend as every surface lists it: `Sources/MentionTrends/Trend.bloom`, the same type on the web and
 * on Android, for this file's TS importers. `type` is `'hashtag' | 'topic' | 'entity' | 'person'`; a
 * `person` trend's `text` is the Oxy account id, and its name and avatar come in `actors`.
 */
export type {
  Trend,
  TrendActor,
  TrendActorName,
  TrendType,
} from '@/Sources/MentionTrends/Trend.bloom';
