/**
 * Topic context notices: the public shape `GET /topic-context` serves.
 *
 * A topic is configured in the backend (`services/topicContext`); only what a
 * reader may see is in these types. Review-only fields of the configuration
 * (match rules, `dataSource`, `proposed`, `metadata`) are never part of them.
 */

/** Where a notice can appear. */
export const TOPIC_CONTEXT_SURFACES = ['search', 'hashtag', 'trend', 'feed'] as const;
export type TopicContextSurface = (typeof TOPIC_CONTEXT_SURFACES)[number];

/** Where a stat's source account is published. Only `mention` and `fediverse` can be read. */
export type TopicSourceAccountPlatform = 'mention' | 'fediverse' | 'x';

export interface TopicContextLink {
  label: string;
  url: string;
}

/** A figure in the card's stats row: number and label, nothing else. */
export interface TopicContextStat {
  id: string;
  /** A number, or the display string exactly as configured (`"1,2 M"`). */
  value: number | string;
  label: string;
}

/** A third party's claim: the line names who says it, and the link is the document they say it in. */
export interface TopicContextStatement {
  text: string;
  source: TopicContextLink;
}

/** A link to the NGO's OWN donation page. Mention never handles donations. */
export interface TopicContextDonation {
  ngoName: string;
  label: string;
  url: string;
}

export interface TopicContext {
  id: string;
  /**
   * Changes whenever what is served changes. No current client reads it; app
   * builds that could dismiss a notice hide it when the field is missing.
   */
  contentVersion: string;
  title?: string;
  body: string;
  /** Attributed claims, each with its source. The app shows only the source link. */
  statements?: TopicContextStatement[];
  /** ISO date (`YYYY-MM-DD`). */
  asOf?: string;
  sources: TopicContextLink[];
  stats: TopicContextStat[];
  donations: TopicContextDonation[];
}

export interface TopicContextResponse {
  topics: TopicContext[];
}

export interface TopicContextSourceAccount {
  platform: TopicSourceAccountPlatform;
  handle: string;
  /** The account's own page, for readers when its posts cannot be shown here. */
  url?: string;
}

/** What the screen behind a stat shows above its feed. */
export interface TopicContextStatDetail extends TopicContextStat {
  topicId: string;
  /** The exact attribution line shown as the header; absent means value and label. */
  headerText?: string;
  sourceName: string;
  sourceUrl: string;
  /** ISO date (`YYYY-MM-DD`). */
  asOf: string;
  sourceAccounts: TopicContextSourceAccount[];
  /** The feed descriptor of the accounts' posts, when at least one account is readable. */
  feedDescriptor?: string;
  hasReports: boolean;
}

/** One ReliefWeb item. Title, date and a link out; nothing of its text is copied. */
export interface TopicContextReport {
  title: string;
  url: string;
  /** ISO timestamp, or `null` when the feed gave none. */
  publishedAt: string | null;
  sourceName: string;
}

export interface TopicContextReportsResponse {
  reports: TopicContextReport[];
}
