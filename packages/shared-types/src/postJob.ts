/**
 * What a post carries of a Mention job (`PostJobContent`, `PostJobInput`) and the vocabularies it names, apart from the job board's
 * own types (`job.ts`, which re-exports these). Generated into its own `.bloom` (`PostJob.bloom`), so a post's types never load the
 * job board's (its application forms, its country list) with every feed.
 */

export const MENTION_JOB_WORKPLACE_TYPES = ['onsite', 'hybrid', 'remote'] as const;
export type MentionJobWorkplaceType = (typeof MENTION_JOB_WORKPLACE_TYPES)[number];

export const MENTION_JOB_EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'temporary',
  'internship',
  'other',
] as const;
export type MentionJobEmploymentType = (typeof MENTION_JOB_EMPLOYMENT_TYPES)[number];

/**
 * `draft` and `expired` are never set by a client request — `draft` is the
 * row's birth state and `expired` is set by the closesAt sweep. Every other
 * transition (`publish`/`pause`/`close`) is an explicit employer action.
 */
export const MENTION_JOB_STATUSES = ['draft', 'published', 'paused', 'closed', 'expired'] as const;
export type MentionJobStatus = (typeof MENTION_JOB_STATUSES)[number];

/**
 * A job's location as a post's attachment carries it: the same JSON as {@link MentionJobLocation} (`job.ts`), its country the ISO
 * code string it is on the wire. Only a post's reader of it is typed loosely: the job board keeps the closed `CountryCode`.
 */
export interface PostJobLocation {
  /** GeoNames id of a Clarity place. */
  placeId?: string;
  /** ISO 3166-1 alpha-2. */
  countryCode: string;
  region?: string;
  city?: string;
}

/**
 * What a post attachment resolves to once denormalized server-side — same
 * pattern as `PostPodcastContent`: the client names an id, the server fills
 * in everything else at write time so a stale/adversarial client can never
 * forge an employer name or a closed job's apparent status.
 */
export interface PostJobContent {
  mentionJobId: string;
  title: string;
  employerName: string;
  employerOxyUserId: string;
  status: MentionJobStatus;
  canonicalUrl: string;
  location?: PostJobLocation;
  workplaceType?: MentionJobWorkplaceType;
  employmentType?: MentionJobEmploymentType;
}

/** What a CLIENT sends when attaching a job to a post: only the Mention job id. */
export interface PostJobInput {
  mentionJobId: string;
}
