/**
 * List-related types for Mention social network
 */

/**
 * Text limits of account lists and starter packs, in UTF-16 code units: the
 * custom-feed and labeler limits. Search folds these columns, so they must stay
 * bounded on every write path.
 */
export const ACCOUNT_LIST_MAX_TITLE_LENGTH = 100;
export const ACCOUNT_LIST_MAX_DESCRIPTION_LENGTH = 500;
export const STARTER_PACK_MAX_NAME_LENGTH = 100;
export const STARTER_PACK_MAX_DESCRIPTION_LENGTH = 500;

export enum ListVisibility {
  PUBLIC = 'public',
  PRIVATE = 'private',
}

export enum ListType {
  USER = 'user',
  TOPIC = 'topic',
  CURATED = 'curated',
}

export interface List {
  id: string;
  _id?: string;
  name: string;
  description?: string;
  visibility: ListVisibility;
  type: ListType;
  ownerOxyUserId: string; // Links to Oxy user
  isFollowing: boolean;
  memberCount: number;
  subscriberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListMember {
  id: string;
  listId: string;
  oxyUserId: string; // Links to Oxy user
  addedByOxyUserId: string; // Links to Oxy user
  createdAt: string;
}

export interface ListSubscriber {
  id: string;
  listId: string;
  oxyUserId: string; // Links to Oxy user
  createdAt: string;
}

export interface CreateListRequest {
  name: string;
  description?: string;
  visibility: ListVisibility;
  type: ListType;
}

export interface UpdateListRequest {
  name?: string;
  description?: string;
  visibility?: ListVisibility;
}

export interface ListFilters {
  ownerOxyUserId?: string;
  visibility?: ListVisibility;
  type?: ListType;
  isFollowing?: boolean;
  search?: string;
}

export interface ListStats {
  totalLists: number;
  publicLists: number;
  privateLists: number;
  totalMembers: number;
  totalSubscribers: number;
  mostPopularLists: List[];
}
