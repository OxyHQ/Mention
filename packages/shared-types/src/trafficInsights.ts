/**
 * Anonymous traffic counters: profile visits and clicks on links inside posts
 * (OxyHQ/Mention#2371). The client reports an event only from a device whose
 * owner opted in to anonymous usage statistics; the server keeps one counter per
 * day and never who caused it.
 */

/** A device opened a local profile, optionally from one of that profile's posts. */
export interface TrafficProfileVisitEvent {
  type: 'profile_visit';
  profileId: string;
  /** The post whose author header or avatar led here, when there was one. */
  fromPostId?: string;
}

/** A device opened a link in a post's text or its link-preview card. */
export interface TrafficLinkClickEvent {
  type: 'link_click';
  postId: string;
}

export type TrafficEvent = TrafficProfileVisitEvent | TrafficLinkClickEvent;

/** `POST /statistics/events` body. */
export interface TrafficEventBatch {
  events: TrafficEvent[];
}

/** Most events one `POST /statistics/events` accepts. */
export const TRAFFIC_EVENT_BATCH_MAX = 20;

/** Longest window `GET /statistics/traffic` answers, in days: the 13-month retention. */
export const TRAFFIC_INSIGHTS_MAX_DAYS = 400;
export const TRAFFIC_INSIGHTS_DEFAULT_DAYS = 30;

/** `GET /statistics/traffic` response. Counts only; no visitor is ever named. */
export interface TrafficInsightsResponse {
  period: { startDay: string; endDay: string; days: number };
  totals: { profileVisits: number; linkClicks: number; profileVisitsFromPosts: number };
  /** One row per UTC day in the window, oldest first, zero-filled. */
  dailyProfileVisits: Array<{ day: string; visits: number }>;
  /** The account's posts with the most link clicks and profile visits in the window. */
  topPosts: Array<{ postId: string; linkClicks: number; profileVisits: number }>;
}
