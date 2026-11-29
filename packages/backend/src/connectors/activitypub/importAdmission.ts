import { MtnConfig } from '@mention/shared-types';
import { apList } from '@oxy.so/federation';
import { normalizeMultilineText } from '@oxy.so/core';
import { computeDeterministicScores } from '../../services/moderation/contentClassification/spamQuality';
import { addToImageHistory, type AuthorImageHistory } from '../../services/quality/imageHistory';
import {
  judgePost,
  type JunkReason,
  type QualityPost,
  type QualityVerdict,
} from '../../services/quality/judge';
import { htmlToPlainText } from '../../utils/federation/htmlToPlainText';
import { normalizePostHashtags } from '../../utils/textProcessing';
import { extractApPoll } from './apPoll';
import {
  extractApContentHtml,
  extractApSummary,
  extractApTitle,
  extractDeclaredCustomEmojiNames,
  isOversizedApNote,
  removeDeclaredCustomEmoji,
} from './apPostContent';
import {
  extractApHashtags,
  extractApMedia,
  extractDeclaredQuote,
  extractInReplyToUri,
} from './helpers';
import { xTimelineHandle } from './xTimeline';

/**
 * WHICH ACCOUNTS THE DISCOVERY BACKFILL COPIES, AND HOW MUCH OF THEM.
 *
 * The discovery backfill walks every resolved remote account, newest-unvisited
 * first, and copies its 100 most recent posts. Measured on 2026-11-24 on the
 * import ledger, that road was 22% of all imports and, with profile views, the
 * bulk of ~300k imported posts a day, while accounts a local user follows were
 * about 0.2% of imports. Each import is several writes on a database that had
 * run out of I/O credit, to fill For You with posts nobody asked for.
 *
 * The rule, in the owner's words: an account a local user FOLLOWS is copied in
 * full (it is not touched here); any other account is on PROBATION, a few posts
 * that let its content speak for itself, filtered by what the content is rather
 * than by how many followers it claims. Followers do not measure quality.
 *
 * Pure policy with no I/O, like `repostTransportPolicy.ts`; the callers supply
 * the one fact it cannot know (whether a local user follows the account). What
 * counts as junk is the quality judge's to say (`services/quality/judge.ts`);
 * this file only reads an ActivityPub note into what the judge asks about.
 */

/** Posts copied from an account no local user follows. */
export const PROBATION_POST_LIMIT = 20;

export interface ActorAdmission {
  /** Posts to copy at most (the walk stops there). */
  limit: number;
  /** True when the account is not copied at all by discovery. */
  skip: boolean;
  /** True when each note is judged on its content before it is stored. */
  filterContent: boolean;
}

/**
 * How the discovery backfill treats one account.
 *
 * - Followed by a local user: the full `fullLimit`, nothing filtered.
 * - An X account through a bridge, not followed: skipped. A bridge account is
 *   a whole timeline a person chose to follow on X, not here, and the bridge
 *   delivers it as one post per tweet and retweet.
 * - Anyone else: {@link PROBATION_POST_LIMIT} posts, content-filtered.
 */
export function discoveryAdmission(input: {
  followedLocally: boolean;
  actorUri: string;
  fullLimit: number;
}): ActorAdmission {
  if (input.followedLocally) {
    return { limit: input.fullLimit, skip: false, filterContent: false };
  }
  if (xTimelineHandle(input.actorUri) !== undefined) {
    return { limit: 0, skip: true, filterContent: false };
  }
  return {
    limit: Math.min(input.fullLimit, PROBATION_POST_LIMIT),
    skip: false,
    filterContent: true,
  };
}

type QualityMode = 'off' | 'shadow' | 'enforce';

/** An outbox note as the screens read it. */
export interface ScreenedNote {
  note: Record<string, unknown>;
  /** The outbox owner, or the member a community relayed. */
  authorUri: string;
}

/** The account whose outbox the notes came from. */
export interface ScreenedActor {
  uri: string;
  type?: string;
}

/** What each screen said about one note, for measuring one against the other. */
export interface NoteJudgement {
  /** The judge's first reason, `keep`, or `unreadable` for a note it failed to read. */
  reason: JunkReason | 'keep' | 'unreadable';
  /** The text screen the judge replaces; it no longer runs under `enforce`. */
  textScreen: 'keep' | 'junk' | 'not_run';
}

export interface NoteScreening<T> {
  /** The notes the deciding screen keeps. */
  admitted: T[];
  /** One per measured note within the size cap, in order. Empty when the judge is `off`. */
  judgements: NoteJudgement[];
}

function hostOf(uri: string): string | undefined {
  try {
    return new URL(uri).hostname;
  } catch {
    return undefined;
  }
}

/**
 * A note as the judge reads it: the body, title, media and poll the post would
 * be stored with, so import and recommendation judge the same thing. Trailing
 * hashtag lines are therefore off the body, as in the stored post.
 */
export function qualityPostOfNote(
  { note, authorUri }: ScreenedNote,
  actor: ScreenedActor,
): QualityPost {
  const customEmoji = extractDeclaredCustomEmojiNames(note);
  const text = removeDeclaredCustomEmoji(htmlToPlainText(extractApContentHtml(note)), customEmoji);
  const { content, hashtags } = normalizePostHashtags(text, extractApHashtags(note));
  const body = normalizeMultilineText(content);
  const { media } = extractApMedia(note);
  return {
    body,
    title: extractApTitle(note, customEmoji),
    structured: extractApPoll(note) !== null,
    hasImage: media.some((item) => item.type === 'image'),
    hasVideo: media.some((item) => item.type !== 'image'),
    spamScore: computeDeterministicScores(body, hashtags.length, {
      // A relayed member's type is not the community's.
      actorType: authorUri === actor.uri ? actor.type : undefined,
      instanceDomain: hostOf(authorUri),
      isFederated: true,
    }).spam,
    // Any attachment counts, including one this server cannot show.
    hasOtherContent:
      apList(note.attachment).length > 0 ||
      extractApSummary(note) !== undefined ||
      extractDeclaredQuote(note, authorUri) !== undefined,
  };
}

/** `undefined` for a note whose reading fails. */
function readNote(note: ScreenedNote, actor: ScreenedActor): QualityPost | undefined {
  try {
    return qualityPostOfNote(note, actor);
  } catch {
    return undefined;
  }
}

/**
 * The quality judge over one outbox page. Each author's image history is counted
 * from the page itself: their own notes that are not replies (boosts are not
 * notes). A page with too few of them leaves the history unknown, and unknown
 * rejects nothing.
 */
function judgeNotes(
  notes: readonly ScreenedNote[],
  actor: ScreenedActor,
): Array<QualityVerdict | undefined> {
  const { sampleSize } = MtnConfig.feed.recommendationQuality.imageFarm;
  const read = notes.map((note) => ({ ...note, post: readNote(note, actor) }));
  const histories = new Map<string, AuthorImageHistory>();
  for (const { note, authorUri, post } of read) {
    if (!post || extractInReplyToUri(note.inReplyTo) !== undefined) continue;
    const history = histories.get(authorUri) ?? { sample: 0, shortCaptionImages: 0 };
    if (history.sample >= sampleSize) continue;
    addToImageHistory(history, post);
    histories.set(authorUri, history);
  }
  return read.map(
    ({ authorUri, post }) => post && judgePost(post, { imageHistory: histories.get(authorUri) }),
  );
}

/**
 * The screen the judge replaces: text alone, so a picture without a caption
 * scores as empty. It keeps deciding while the judge is only measured, and goes
 * when `FEDERATION_IMPORT_QUALITY` stays at `enforce`.
 */
function passesTextScreen(note: Record<string, unknown>, actor: ScreenedActor): boolean {
  const text = htmlToPlainText(extractApContentHtml(note));
  const { spam, quality } = computeDeterministicScores(text, 0, {
    actorType: actor.type,
    instanceDomain: hostOf(actor.uri),
    isFederated: true,
  });
  const gate = MtnConfig.feed.discoveryGate;
  return spam < gate.spamRejectThreshold && quality > gate.qualityRejectThreshold;
}

/**
 * Which notes of an account on probation are worth storing, by `mode`
 * (`FEDERATION_IMPORT_QUALITY`):
 *  - `off`: the text screen decides; the judge does not run.
 *  - `shadow`: the text screen decides; the judge's answer is reported beside it.
 *  - `enforce`: the judge decides.
 *
 * In every mode an oversized note ({@link isOversizedApNote}) is dropped unread,
 * because the importer refuses it. Under `enforce` a note the judge fails to read
 * is KEPT: unknown is never junk, and the importer still decides about it.
 *
 * `measured` says which notes to report a judgement for; every note given still
 * counts towards its author's history.
 */
export function screenProbationNotes<T extends ScreenedNote>(
  notes: readonly T[],
  actor: ScreenedActor,
  mode: QualityMode,
  measured: (note: T) => boolean = () => true,
): NoteScreening<T> {
  const sized = notes.filter(({ note }) => !isOversizedApNote(note));
  const textKeeps =
    mode === 'enforce' ? undefined : sized.map(({ note }) => passesTextScreen(note, actor));
  const verdicts = mode === 'off' ? undefined : judgeNotes(sized, actor);
  return {
    admitted: sized.filter((_, index) =>
      textKeeps ? textKeeps[index] : verdicts?.[index]?.verdict !== 'junk',
    ),
    judgements: sized.flatMap((note, index) => {
      if (!verdicts || !measured(note)) return [];
      const verdict = verdicts[index];
      return {
        reason: verdict ? (verdict.reasons[0] ?? 'keep') : 'unreadable',
        textScreen: textKeeps ? (textKeeps[index] ? 'keep' : 'junk') : 'not_run',
      } satisfies NoteJudgement;
    }),
  };
}
