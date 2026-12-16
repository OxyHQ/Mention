/**
 * Which authors of a thread's replies fold under "show more" (their Ethos is
 * negative). The server only MARKS them (`ReplyFeedItem.ethosFolded`); the app
 * folds. Nothing is removed, and a reader who opens the fold sees every reply.
 *
 * INERT while Oxy's scoring is off: the global switch is read first (one cached
 * read), and with it off no account's standing is read at all, so a thread costs
 * nothing extra. Open when Oxy cannot answer, and for a federated author, who has
 * no Oxy Ethos.
 */

import { isEthosNegative } from './gates';
import { ethosScoringEnabled, getEthosStanding } from './standing';

/** A page's authors are read together, but never for longer than this. */
const FOLD_DEADLINE_MS = 600;
/** Distinct authors read per page: a page holds at most a few dozen. */
const MAX_AUTHORS_READ = 100;

const NONE: ReadonlySet<string> = new Set();

export async function negativeEthosAuthors(
  authorIds: Iterable<string>,
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(authorIds)].slice(0, MAX_AUTHORS_READ);
  if (ids.length === 0 || !(await ethosScoringEnabled())) return NONE;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ReadonlySet<string>>((resolve) => {
    timer = setTimeout(() => resolve(NONE), FOLD_DEADLINE_MS);
  });
  const read = Promise.all(ids.map(async (id) => ((await isNegative(id)) ? id : undefined))).then(
    (found) => new Set(found.filter((id): id is string => id !== undefined)),
  );
  try {
    return await Promise.race([read, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function isNegative(id: string): Promise<boolean> {
  return isEthosNegative(await getEthosStanding(id));
}

/** The posts of a replies page that fold: native authors with negative Ethos. Never the reader's own, nor a pinned reply. */
export async function markEthosFolded<
  T extends {
    id: string;
    user?: { id?: string; isFederated?: boolean; federation?: unknown };
    pinned?: boolean;
  },
>(items: T[], viewerId: string | undefined): Promise<void> {
  const candidates = items.filter(
    (item) =>
      item.user?.id &&
      item.user.id !== viewerId &&
      !item.user.isFederated &&
      !item.user.federation &&
      !item.pinned,
  );
  const negative = await negativeEthosAuthors(
    candidates.map((item) => item.user?.id).filter((id): id is string => Boolean(id)),
  );
  if (negative.size === 0) return;
  for (const item of candidates) {
    if (item.user?.id && negative.has(item.user.id)) {
      (item as T & { ethosFolded?: boolean }).ethosFolded = true;
    }
  }
}
