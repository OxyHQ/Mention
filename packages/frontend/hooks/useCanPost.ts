import { createContext, useContext } from 'react';

interface PostingAccess {
  canPost: boolean;
  appealUrl: string | null;
}

export const OPEN_POSTING: PostingAccess = { canPost: true, appealUrl: null };
export const PostingAccessContext = createContext(OPEN_POSTING);

/** The viewer's single standing, including the server-provided appeal link. */
export function usePostingAccess(): PostingAccess {
  return useContext(PostingAccessContext);
}

export function useCanPost(): boolean {
  return usePostingAccess().canPost;
}
