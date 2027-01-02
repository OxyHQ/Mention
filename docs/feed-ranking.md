# Feed ranking, classification, safety and interstitials

Deep detail behind the feed rules in `AGENTS.md`. Feeds live in
`packages/backend/src/mtn/` — ForYou, Following, Author, Hashtag, Explore,
Custom, Videos feeds + tuners; see `docs/architecture.mdx` § Feed engine for
the descriptor system.

## Composing feeds

A preset chooses sources, filters, ranking signals and an execution profile in
`definitions/presets.ts`. Sources return candidates. The engine merges them by
post ID before ranking, pagination and hydration. A feed that needs material
from several surfaces can reuse their sources without running another feed or
mixing scores and cursors from separate requests.

| Preset               | Candidate selection                                                                                          | Ordering                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| For You, signed out  | Recent public roots and recent high-engagement roots in readable languages                                   | Engagement and recency, then a wider popular fallback |
| For You, signed in   | The same two public sources plus follows, subscriptions, lists, affinity, social activity, topics and region | Personalized ranking with room for trusted sources    |
| Following            | Followed authors, subscribed lists and followed communities                                                  | Chronological by default, with optional relevance     |
| Trending             | Popular public roots plus recent public roots with engagement                                                | Engagement and recency                                |
| Discover             | Public originals outside the follow graph                                                                    | SQL score including recency decay and relevance       |
| Mutuals              | Authors who follow the reader back                                                                           | Recent first, with author spacing inside each page    |
| Popular with Friends | Posts with engagement by followed accounts                                                                   | Distinct social engagement and recency                |
| Friends of Friends   | Second-degree accounts outside direct follows                                                                | Recent first, with author spacing inside each page    |

The stored definition of a custom feed can reference modules exposed by the
registry. The server validates that choice and supplies the execution profile.
`trending` and `globalDiscovery` can run with only public inputs. The former
is the recent candidate source. The preset named Trending combines `popular`,
which can widen its time window, with `globalDiscovery` restricted to roots that already have engagement. A chronological custom feed passes its time
and ID boundary to both public modules. Ranked sessions instead track source
progress and pending candidates independently.

`definitions/socialInputs.ts` determines the graph reads from the active
sources and signals after applying the viewer's age profile. A missing required
graph returns a retryable error during an outage. A delegated connection
without a two-hop read receives a 403 for Friends of Friends. The person's
own session uses the viewer-scoped Oxy endpoint. A missing optional mutuals
signal leaves the other sources available.

## Explicit interests and account suggestions

Welcome and Settings change one membership at a time through `PUT /profile/settings/interests`. Concurrent changes to
different chips preserve each other in the existing settings array. A catalogue choice feeds the topic candidate source and
adds a 1.25 multiplier to matching posts in For You. The Mention interest `friends-and-family` gives a 1.5 multiplier to
directly followed authors, including accepted federated follows. The larger multiplier wins. The choice never labels a
post, requests contacts or infers kinship. Changes invalidate the ranked session and leave learned preferences untouched.

The initial topic hierarchy supplies picker suggestions, English and Spanish classifier terms and the parent of each
recognized subtopic. The scheduler resolves the initial vocabulary in one registry batch. Learned associations can add
further topics. Older posts keep their classifications until they are processed again.

For signed-in readers, `GET /recommendations?topic=<slug>` uses the existing 30-day projection of public, published,
original posts. It considers at most 2,000 recent matching rows and requires evidence on at least two UTC dates. A burst
within a single day contributes once. Concurrent requests for one topic can share the in-flight public aggregate.
Each request applies its own visibility and exclusion checks before scoring.

For the eligible shortlist, one indexed batch reads up to 1,000 characters from each imported public biography.
Matching subject and occupation terms give a bounded lift before the Oxy ranking call. Mention then orders the
eligible profiles Oxy returned, using the public description for profiles without a previous match. A match counts
once. A title like CEO or professor is weak evidence, and no title proves identity or replaces repeated coverage.
For example, the same writer can qualify independently for journalism, technology and science. The profile rules
currently cover English and Spanish. Delegated connections without a foreground viewer cannot request the personalized
ranking. They receive a 403 before any ranking work.
An empty result leaves the grid without extra profiles. No permanent author category, contact list or per-viewer
copy of the evidence is stored.

Automatic discovery also checks for repeated standalone prose within one import batch per author. This uses the
existing import admission mode. Shadow counts only, and enforcement drops repeats. Requested imports, replies, followed
authors and posts with media or additional content keep their existing treatment.

## Topics that are never a signal about a person

Health is a topic of posts and never of people. `EXCLUDED_USER_SIGNAL_TOPICS` in
`packages/backend/src/services/topics/excludedUserTopics.ts` is the one list, and every name is resolved through `topicName`, so `#fitness`,
`#mentalhealth` and `Mental Health` reach the same answer as `health`.

A post keeps its `health` classification (`classification_topics`, the topic refs). Search, trending, the topic pages
and safety read the post, not the reader. Nothing keyed by an account records, weighs or reacts to it:

- learned topic weights (`user_behavior_topics`), the hidden topics (`user_behaviors.hidden_topics`), the onboarding
  interests (`user_settings.interest_tags`), followed hashtags that resolve to it, and the Redis recent-topics set;
- ranking, personalization and discovery read none of them: topic affinity, hidden-topic penalties, the interest boost and
  topic candidates, the novelty boost and the video affinity lane.

The stores are the boundary: the behaviour repository neither writes nor reads an excluded topic (a stored row is
dropped by the next write of that account), and the settings repository drops it from interests. A post classified under
an excluded topic teaches nothing about the reader under any of its labels, because free-form labels such as `diabetes`
cannot be listed. Selecting the interest or following the hashtag answers 400; clearing and unfollowing still work.
Migrations `0225` and `0226` removed what was stored before.

## Unified Content Classification (two-stage hybrid)

All posts — native AND federated — go through the same classification
pipeline at ingest.

**Stage A — deterministic baseline** (`services/moderation/BaselineContentClassifier.ts`,
pure/sync). Runs at all ingest chokepoints: `PostCreationService`,
`feed.controller` reply path, `OutboxSyncService.insertMany`,
`InboxProcessingService`. Writes a `postClassification` subdoc:

- `languages: string[]` — SINGLE multi-language field (verified ISO 639-1
  codes, primary first, deduped, cap 3). Detection is local and deterministic:
  Unicode-script evidence plus ELD (`eld`, extra-small n-gram set, 60
  languages including Catalan, Basque, Danish, Czech and Slovak), run on the
  post's prose (links, mention placeholders, handles, emoji and markdown
  markers removed). A language is accepted when ELD calls it reliable AND it
  beats the runner-up score by >= 0.04; a second language is kept when the
  sentences confidently detected as it hold >= 30% of the text. Federated:
  `extractApLanguages` reads AP `language` + all `contentMap` keys, but those
  labels do not grant distribution by themselves. Kana or hangul that
  make up at least half of the letters correct contradictory labels (a quoted
  `きんかくじ` in English prose does not). A language the post already carries
  — the author's or origin's declaration, or, on a re-classification, the
  languages it is stored under (`previousLanguages`) — is replaced only on
  strong evidence: >= 40 letters and >= 5 words of prose, a reliable verdict
  beating the runner-up by >= 0.1 and the carried language's own score by
  > = 0.15, and a carried language ELD knows (so a declared Galician post stays
  `gl`). An undeclared body needs >= 12 letters and >= 3 words. Ambiguous
  bodies, and languages ELD lacks, produce `languages: []` rather than a
  neighbour's label. Feed membership is ANY-OVERLAP against this canonical
  field.
- The primary rendition's tag follows the resolved language
  (`applyDetectedPrimaryTag`): an untagged primary takes it, and a declared
  tag the classifier contradicted is replaced, so `textLang` and translation
  never disagree with the classification.
- Top-level `post.language` = `languages[0]` (primary, the AP protocol
  field).
- Sensitive, spam, quality, toxicity scores
  (`services/moderation/contentClassification/spamQuality.ts`), normalized hashtags,
  rule-based topics via `TopicClassifier`.
- Status: `'baseline'` (Stage A ran), written with the signals by
  `baselineClassificationRecord`, the one place that builds them. `'pending'`
  means no classification exists. Features that need a classified post (Boost)
  accept `'baseline'`, because Stage B is off in production.
- `BASELINE_CLASSIFIER_VERSION` — ranking only trusts scores stamped at or
  above this version. Bump it whenever a Stage-A signal changes meaning so
  older stamps stop being honored.

### Canonical evidence and provenance

External metadata is evidence, not an unconditional fact. At an ingest boundary,
Mention normalizes the declaration, compares it with independently observable
deterministic evidence where that comparison is reliable, and persists one
canonical value. Consumers do not repeat their own inference. For language, the
result is `postClassification.languages`; the top-level `post.language` mirrors
its primary value for ActivityPub, and hydration exposes the selected rendition
as `content.textLang`.

The same language reconciliation applies to native posts. Compose's selected
language is evidence, but a body that clearly identifies another language is
stored under the detected language. This covers a reader who forgets to change
the Compose selector. An ambiguous body remains unclassified and therefore does
not enter language-personalized recommendations under a guess. A future
Compose warning may offer to change the selector before publish; the backend
check remains mandatory because clients can be old, offline-first, or bypassed.

For a post with several declared languages, the visible primary rendition is
validated before those labels can widen recommendation membership. Future
per-rendition UI warnings must still inspect each `(tag, body)` pair rather than
comparing every declared tag with only the
primary body.

The reconciliation rule must be conservative and auditable:

- preserve a declaration when evidence is absent, short, or ambiguous;
- override only a strong contradiction with a documented threshold;
- preserve real multi-value structures whose other values cannot be checked
  against the currently visible rendition;
- version every semantic change and backfill older rows;
- keep declared and derived inputs available at the ingest boundary for tests
  and diagnostics, without making every read surface infer again.

The same shape should be used when other canonical fields gain validators — for
example content kind versus MIME/media rows, sensitivity versus CW/hashtags,
link identity versus canonical URL, and repost ownership versus the referenced
original. Those validators are not implied to exist merely by this policy; each
requires its own schema contract, confidence rule, tests, version bump, and
backfill before a consumer may rely on it.

**Stage B — async AI enrichment** (`PostClassificationService`, Kaana's
`instant` power level through `@kaana.ai/sdk`; off unless
`POST_CLASSIFICATION_ENABLED`). Its queue is every `'pending'` or `'baseline'` post. Mention never names a provider,
deployment or routing profile; Kaana picks the model of the level and Oxy's
grant applies Mention's policy.
`updatePostRecord` takes a PARTIAL patch of only the AI-owned fields — the
Stage-A deterministic fields (languages, region, hashtagsNorm, version,
sensitive) survive by the patch TYPE, not by convention. Never a whole-subdoc overwrite (would wipe Stage
A fields). Topics via `postClassification.topicRefs` resolved through
`TopicService.resolveTopicRefs`. Readers prefer `topicRefs`, fall back to
the Stage-A slug-only `postClassification.topics`, then neutral (`[]`).

## Discovery-quality rollout

The [Jev shadow lane](./jev-shadow-evaluation.md) evaluates recent native public
posts into a separate ledger (`post_evaluations`). Nothing reads it yet: it does
not change canonical classification, feed ranking or admission.

Two gate PROFILES, one runtime switch. For You and Explore apply the full
discovery gate (`minLength`, `lowEffortGate`, `nativeEngagement`, `minQuality`,
`noContentWarning`); Trending, Videos and Media apply recommendation HYGIENE only
(`noContentWarning`) — an engagement floor on the feed that IS the
high-engagement tail, or a length floor on a feed of videos, would not make them
cleaner, it would make them a different feed. Followed, affinity and list lanes
remain trusted on both profiles. The popular fallback also runs its
definition's gate, scanning to fill rather
than filtering a window already cut to the page, so a rejection backfills instead
of shortening it; `hasMore` and the cursor describe how far the scan consumed the
SOURCE, which is what keeps a run of rejected posts from reading as the end of
the feed.

`DISCOVERY_GATE_ROLLOUT` is the single runtime authority: `shadow` (the default)
measures without filtering, `experiment` enforces for the stable authenticated
`gate-on` cohort while keeping `gate-off` and anonymous traffic as control, and
`enforce` filters everyone. Module selection remains controlled by
`FOR_YOU_DISCOVERY_GATE`, whose allowlist lives in `config/index.ts` and has to
cover BOTH profiles — naming a module it lacks stops the process booting, and
`presetDefinitions.test.ts` asserts the two lists agree.

**The shadow measurement is retained in CloudWatch.** `feed_discovery_gated_total`
and every other metric in `utils/metrics.ts` is published once a minute as
CloudWatch EMF (namespace `Mention/Backend`, `@oxy.so/telemetry/metrics`): the
metric total is a CloudWatch metric with history, and its labels (`reason`,
`source`, `shadow`) are properties of the log line in `/oxy/ecs`, broken down in
Logs Insights with `filter ispresent(feed_discovery_gated_total) | stats
sum(feed_discovery_gated_total) by reason, source, shadow`. Until 2026-10-17 the
registry was prom-client, exposed only by an IP-restricted endpoint nothing
scraped, so no history exists before that date. `DISCOVERY_GATE_ROLLOUT` is set
in neither SSM nor the `oxy-mention` task definition, so production runs the
`shadow` default.

A gate filter may declare `needsAuthor`. The engine then runs it in a SECOND pass
over the merged pool, after resolving that pool's authors in one batch — the same
`resolveUserSummaries` ranking uses, handed on to `rankPosts` so a request pays
for one resolution rather than two. Not knowing is never a verdict: a batch that
could not be resolved leaves `ctx.authorSummaries` UNSET, which is deliberately
distinct from an empty map (a real answer), counts
`feed_author_gate_neutral_total{reason="no_map"}`, and makes every author-aware
rule abstain. An identity outage costs the gate its opinion, not the reader their
feed.

The structural branch rejects decoration with no letters or numbers and no
media/poll. It does not impose a language-biased minimum prose length: brief
text such as “Sí” or “猫” survives and the spam, trusted-quality, engagement,
freshness and personalization branches make the remaining decision.

**Do not move the rollout to `enforce` as it stands.** The Stage-A baseline
scores a post with no caption at quality 0 (base, minus the tiny-text, no-letter
and no-real-text penalties), and `lowEffortGate` rejects a trusted quality at or
below 0.2 even when the post carries media. Enforcing it would remove captionless
drawings, comics and photos from discovery. The rules below do not read that
score.

## Recommendation quality

Rules for what Mention puts in front of a reader who did not choose it
(`mtn/feed/recommendation/`, thresholds in `MtnConfig.feed.recommendationQuality`).
They are always on, independent of `DISCOVERY_GATE_ROLLOUT`, and read only the
shape of a post or of an account's recent posts: never its subject or viewpoint.

**One judge.** What counts as junk is decided in one place,
`packages/backend/src/services/quality/judge.ts` (`judgePost`): a pure verdict over a post's shape and
what is known about its account. A rule fires only on evidence the caller
supplies, so each consumer applies the rules it can support. Recommendation
supplies shapes and image histories, which gives it the three rules below. The
[federated import](./federation-behaviors.md#which-accounts-the-discovery-backfill-copies-importadmissionts)
also supplies a spam score and whether a post carries anything besides its body,
which adds `confident_spam` and `no_content`.

**Where.** Definitions with `execution.recommendation`: For You (its discovery
lanes, the signed-out page and the never-blank fallback), Explore, Videos, Media,
Trending and Popular with Friends. Following, profiles, lists, saved, hashtag,
topic, trend and custom feeds and search are untouched.

**Who is exempt.** For a signed-in reader: their own posts, followed authors and
communities, subscribed-list members, bell subscriptions, accepted co-authors
among those, authors with a real learned relationship
(`candidateSources.minAffinityAuthorWeight`), and anything a following, list or
bell lane offered. The affinity lane also admits authors by topic and hashtag
interest, so it is screened (`SourceModule.recommendsUnchosen`).

| Rule (`reason`)    | Rejects                                                                                                                                                                                                                                                             | Measured on owner labels                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `image_farm`       | An image (no video or GIF; no poll, article, event, room or podcast) with at most 40 letters of its own, from an account where at least 60% of its last 30 original posts (read among its last 60 public posts) have that shape, and at least 6 originals are known | 36 bad, 1 follow-only, 4 good                |
| `hashtag_stuffing` | At least 3 hashtags and `hashtags x 3 >=` words of prose                                                                                                                                                                                                            | 1 bad, 0 good                                |
| `broken_body`      | A body holding `javascript:void(0)`                                                                                                                                                                                                                                 | Seen in production, none in the labelled set |

The labels are 520 owner judgements of posts and videos (116 bad, 42 follow-only,
362 good). Together the rules catch 37 of the bad (32%) at 4 of the good (1.1%).
"Own letters" excludes links, hashtags and mentions, and includes a link post's
headline. Both length rules abstain on text in Han, kana, Hangul, Bopomofo, Thai,
Lao, Khmer or Myanmar script: their thresholds were never measured there, a whole
sentence can run well under forty letters, and a Korean word is often two. A
picture with no such caption, or a body that is only hashtags, is still judged. The image shape alone is not a rule: it also catches 4% of the good, so
the account's history decides, which is what keeps an artist who also writes.
Short text posts and short-captioned videos are deliberately not filtered (the
owner approves most of them), and there are no keyword lists. The hashtag rule has
little evidence behind it, and an art post captioned mostly with tags meets it.

**Cost and failure.** A screen is two primary-key reads over the candidates that
arrive as shells (assembled candidates need none), plus, for authors of
short-captioned images only, history statements of 25 authors (at most 100 a
request), each author bounded by `posts_owner_chrono_idx` and each statement by a
2 s timeout. Histories are cached for an hour (ten minutes below the minimum
sample) in Redis with a one-minute
in-process copy; concurrent pages share a read, and a task whose read failed
leaves the database alone for 30 s. It fails open: unreadable evidence, or
evidence not ready within `screenDeadlineMs`, keeps the candidate.

**Backfill and cursors.** Rejection happens before a candidate takes a pool slot
or a page position. The popular fallback overfetches and reads up to
`maxScanWindows` (two) windows, and its cursor continues after the last row
consumed; ranked sessions keep their two source windows per request. When a
further window fails and something is already collected, these surfaces serve it
with a cursor that offers the failed window again.

**An unreadable follow list.** If Oxy cannot answer who a signed-in reader
follows, the screen and the variety abstain for that request, so followed authors
are never judged as strangers.

**Originals across pages.** Ranked recommendation sessions use the direct
quote or repost target of each ranked thread anchor, falling back to its own
ID. The previous page counts as one appearance. A second reaction waits behind
unseen originals, with rank order preserved within each round. Chosen authors
keep their priority. The policy runs before the existing author and discovery
limits. It stores one page of IDs, preserves whole threads and leaves unserved
reactions available for later pages. Chronological feeds, explicit custom feeds
and stateless continuations keep their own ordering.

**Page variety** applies to signed-out pages, popular-fallback pages, Explore and Trending.
Personalized Home and Popular with Friends also apply it in ranked sessions when the reader allows diversity.
The reader's chosen authors are exempt from the caps. The engine considers up to 16 adjacent slices to break
runs of authors, topics, stories, replies and networks. Ranked sessions remember eight mix keys. To space
coverage of one event, the engine compares a short digest of its story key with the last four entries.
The history contains no post text. Following uses this ordering only in relevance mode. Mutuals, Friends of Friends and recognized topic feeds spread
authors inside the existing chronological page, preserving its watermark, thread boundaries and membership.

For You checks how many authors and selected subjects the indexed topic candidates cover. If the pool
is concentrated or a choice is absent, it rotates through missing subjects and different publishers in
the shared language window. A sufficient indexed pool can use warm hints without waiting for a cold scan.
Only public candidate IDs are retained for these hints. Current visibility, language, safety and subject
checks run again before the posts enter the lane.

The selection rules live in [pageVariety.ts](../packages/backend/src/mtn/feed/recommendation/pageVariety.ts).

- near-identical text from different authors appears once per page (identical
  text of 25 letters or more, or 60% shared five-word shingles);
- signed-out pages prefer two posts per author, two stories about the same
  event per twenty posts and three posts per primary topic per twenty posts.
  A thread counts all its posts and stays intact.
- signed-in pages use `ranking.diversity.maxPerAuthorPerPage` and prefer
  at most three posts per story and a quarter of the page per primary topic.
- On mixed ranked pages one network is limited to 60% rounded up, with a minimum allowance of three.
  The coarse groups are native, Bluesky, X and other federated posts. This uses transport metadata only.

A post over a cap is deferred and fills the page only if it would otherwise be
short. A ranked session keeps it pending and drops a collapsed copy; the popular
fallback and the stateless ranked page have nowhere to defer to, so a deferred
post can be skipped for that scroll.

**Switching off.** `recommendationQuality.enabled: false` removes the screen and
the variety; `pageVariety.enabled: false` removes the variety alone. Both need a
deploy. Bump `revision` when a rule changes membership: it separates the
anonymous-cache namespace, and ranked sessions bind to the whole block, so older
continuations answer the typed 410. Explore's first page from the previous
namespace stands in, without its continuation, until one is built under the
current rules.

**Metrics:** `feed_recommendation_rejected_total{reason,descriptor}`,
`feed_recommendation_held_total{reason,descriptor}` and
`feed_recommendation_screen_unavailable_total{reason,descriptor}`.

### What the judge keeps (`QUALITY_STORE`)

`packages/backend/src/services/quality/store/`, tables in
`packages/backend/src/db/schema/quality.ts`.

| Value           | Written                          | Read to decide                                      |
| --------------- | -------------------------------- | --------------------------------------------------- |
| `off` (default) | nothing                          | nothing                                             |
| `shadow`        | rejected posts and account notes | nothing: every page is the same as with `off`       |
| `enforce`       | the same                         | a fresh account note answers for the author's posts |

- **`post_quality`** holds only verdicts that differ from the default: a post the
  screen rejects gets a row, and loses it when it passes the same rule again. A
  row of an older `revision` says nothing.
- **`account_quality`** holds counts from an account's recent original posts
  (`sample`, `short_caption_images`, `junk`), written when the screen needs the
  account's history. An account below the minimum sample has no row, so a new
  account is judged by the post. Native and fediverse accounts alike. A note is
  replaced when it is seven days old (or the rules changed), or by the review,
  and not before, in `shadow` as in `enforce`. One nobody recomputes for 30 days
  expires.
- **Review.** On the scheduler leader, between 02:00 and 06:00 UTC, the notes
  with `junk > 0` and older than five days are read again, ten accounts a minute
  at most. A slow or failed batch rests it, up to 30 minutes.
  `QUALITY_ACCOUNT_REVIEW=false` stops it.
- **`quality_signals`** holds revocable outside judgements (`jury`, `viewer`).
  [Jury decisions](./moderation-crowdsource.md#jury-decisions-as-quality-signals)
  write the first; [show less like this](#show-less-like-this-quality_feedback)
  the second.
- Who reads them: [consulting the evidence](#consulting-the-evidence-quality_signals).

Writes wait 30 s in memory, are compared with what is held, and are dropped
rather than queued past a per-task hourly budget of rows written
(`packages/backend/src/services/quality/store/limits.ts`: 2,000 post rows, 1,000
notes). Under `enforce` a note may be up to seven days old, where `off` rereads an
account's posts hourly. Notes that cannot be read are skipped for a while and the
posts read instead.

**Before `enforce`:** `quality_account_note_drift_total{farm_changed}` measures
what it would change. In `shadow`, every reading of an account's posts that finds
a note `enforce` would still trust (current rules, under seven days old) counts
whether that note would have judged the account differently, so the `true` share
estimates how often `enforce` would judge an account differently. Read at least seven
days of `shadow`: a young note agrees almost by construction. It counts readings
of posts (about one an hour per account the screen asks about), not posts served,
leaves out the review's own reads, and sees nothing for a note whose write was
dropped. Also read `quality_store_writes_total`, `quality_store_dropped_total`,
`quality_account_history_total{source}` and `quality_account_review_total`.

**Switching on and off** means changing the `QUALITY_STORE` constant in
`fixedEnvironment` (`packages/backend/src/config/index.ts`) in a pull request; the
constant is `off` in production ([behaviour switches](./AWS_DEPLOYMENT.md#behaviour-switches)).

**Reverting the code.** Keep migrations `0160` to `0162` of the quality store
(their journal entries, snapshots and tables) and the schema that declares them
(`db/schema/quality.ts`) in any revert, or the schema and migration parity check
asks for the tables to be dropped. Without this code nothing erases
`account_quality` or `quality_signals` when an account is deleted, and nothing
expires the notes, so empty both after the revert is deployed:
`truncate table account_quality, quality_signals;`. `post_quality` names no
account and its rows still go with their posts.

**Search is Postgres full-text.**
`postContentVariants.searchVector` is a generated `tsvector` column,
`to_tsvector('english', coalesce(body, ''))`, queried with
`websearch_to_tsquery('english', ...)` in `routes/search.ts`. It is
unconditionally English — there is no per-document `language_override`
mechanism to get wrong.

### Consulting the evidence (`QUALITY_SIGNALS`)

`packages/backend/src/services/quality/standing.ts` reads the stored rows into
one answer for every consumer; `services/quality/consume/` fetches them.

| Value           | Read                     | Applied                                           |
| --------------- | ------------------------ | ------------------------------------------------- |
| `off` (default) | nothing                  | nothing                                           |
| `shadow`        | the evidence of each use | nothing: `quality_signals_effect_total` counts it |
| `enforce`       | the same                 | the table below                                   |

**Precedence.** A standing jury ruling beats a model's verdict (`vision` rows of
`post_quality`), which beats the rules', in both directions: a model's `keep`
overrules them. A stored verdict older than seven days, or of another revision,
says nothing.

| Consumer        | Under `enforce`                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recommendations | A stranger's post a jury or a model holds as junk, or a repost of a ruled post, is left out; one a model cleared passes. A ruled post is also left out of a stranger's thread context and of what a ranked session still holds. When an account's history cannot be read in time, a stored rules verdict answers for its picture.                                   |
| Ranking         | A stranger's post ranks lower by its account: linearly once more than half of its posts other than short-captioned pictures are junk, down to 0.6 when all of those are; times 0.5 for an account a jury ruled against whole or on two posts. Never removed for it. An account without a note or a ruling weighs 1.                                                 |
| Search          | Nothing is removed. On a plain word search, posts held as junk move below the rest of the same page. `from:`, `to:`, a quoted phrase, the reader's own posts, followed authors and communities, subscribed lists' members and belled accounts are left in order; so is the page when any of those cannot be read.                                                   |
| Import          | Only the discovery backfill, and only for accounts nobody here follows or has asked to follow. When a read is too small to show an account's image history, its stored note answers. A profile somebody opened and a custom feed read for its viewer are never judged by a note. A ruling against an account drops none of its posts: each is judged by what it is. |

**Pictures never weigh an account.** A drawing or a photo with few words,
whatever script its caption is in, is judged by itself. The ranking weight reads
the junk among the account's _other_ posts only, and says nothing below six of
them. It is derived from the note's counts (`junk - short_caption_images` over
`sample - short_caption_images`), which is exact for an image farm and otherwise
an under-count.

**What is never touched.** Everything the screen exempts stays exempt
(`mtn/feed/recommendation/viewerChoice.ts`): a note or a signal never hides or
lowers what a reader chose. Following, profiles, lists, saved, direct links,
threads and notifications consult nothing.

**Where ranking weighs.** Ranked pages and ranked sessions, whose order the
engine decides. The popular fallback and a pre-scored page served without a
session keep their order: their cursor is the score.

**Expected effect on the labelled set.** None of the three rules changes, and
the screen leaves out at least what it left out before: stored evidence only adds
rejections, except a model's `keep`, and no model writes one yet. The weights are
not measured against the labels and move order, not membership: read `shadow`
(`effect="weigh"`) and sample what they would lower before `enforce`.

**Cost and failure.** One transaction per screened page with two primary-key
lookups (`post_quality` by the page's posts, `account_quality` by their
authors); jury rulings are read whole, at most 5,000, once a minute per task, so
an appeal is felt within a minute; a search adds the same lookup of its page; an
import read adds one join of `federated_actors.uri` to `account_quality`. Every
statement has a 500 ms timeout. A failed read leaves the decision as it is with
the switch `off`, is counted in `quality_evidence_unavailable_total{consumer}`,
and rests that task's reads, longer each time in a row.

**Switching.** As `QUALITY_STORE`: change the `QUALITY_SIGNALS` constant. There is little to consult unless
`QUALITY_STORE` has been writing.

### Show less like this (`QUALITY_FEEDBACK`)

The app offers it in a post's menu on the recommendation feeds
(`RECOMMENDATION_FEED_SOURCES`), for another account's public post. It keeps one
`viewer` signal per reader and post
(`packages/backend/src/services/quality/store/viewerSignals.ts`); a repost's
signal is about the post it carries.

| Value               | The app                                | The reader's recommendations                     |
| ------------------- | -------------------------------------- | ------------------------------------------------ |
| `off`               | does not offer it                      | nothing is read; listing and undo still answer   |
| `shadow`            | does not offer it; the API still keeps | unchanged; kept taps counted (`source="viewer"`) |
| `enforce` (default) | offers it                              | changed as below                                 |

`shadow` measures what the taps already kept would change (and whatever another
client sends). The app is told to offer the button only under `enforce`: one that
says "got it" and changes nothing is not offered.

**Undo.** The toast offers it at once. Settings, For You lists every post the
reader still has a standing tap on (`GET /posts/less-like-this/mine`), each with
an undo, including one that is gone or no longer readable.

Under `enforce`, in
`packages/backend/src/mtn/feed/recommendation/viewerPreference.ts`:

- the post, and a repost of it, leave that reader's recommendation feeds, their
  thread context included;
- its author ranks lower for them (weight 0.5, then 0.25 from a second post of
  theirs). A topic ranks lower (0.7) after three distinct posts. Each post
  contributes once. A specific label takes precedence over general news and
  journalism labels. A parent affects its children, while feedback on a child
  leaves siblings alone. Neither weight removes a post.
- an account they follow, subscribe to or list, and their communities, are never
  weighed. A relationship the app only learned from their activity is;
- taps older than 90 days say nothing; the newest 200 are read.

Nothing is written into the learned behaviour: the preference is derived from the
standing signals on every page, so an undo restores it exactly. A ranked session
weighs the posts it already holds from its next page. The popular fallback, which
pages on its own cursor, moves a lowered post to the end of the page it was read
on, so none is skipped.

**Brigading.** A viewer signal changes the feeds of the person who gave it and of
nobody else: no consumer reads another person's, the jury rulings read excludes
them, and they reach no account note, so any number of taps costs an author
nothing with anyone else. `quality_viewer_signal_total{op="say",people}` measures
how many people stand behind one post. A shared rule would need that evidence, a
threshold, and defences against new and coordinated accounts; there is none.

**Cost.** One read per recommendation request of a signed-in reader: their signals
off `quality_signals_actor_idx`, joined to `posts` by primary key, 500 ms
timeout, fail-open. A failed read rests that reader's preference for a minute;
five different readers failing, with none answering in between, rest the task's
reads with backoff.
Writes are limited to 30 a minute per account.

**Retention.** A `viewer` signal untouched for 90 days says nothing and is swept
by the expiry job (`sweepExpiredViewerSignals`, `packages/backend/src/db/expiry.ts`),
in bounded batches; it walks the table, and rests a day once drained. Jury rulings
are not swept.

These weights are first values, not measured against any label.

## Read-Surface Safety Gating

Sensitive/NSFW gating and muted words are per-VIEWER safety rules, not feed
features — every surface that shows a viewer other people's content applies
them. Three modules, no fourth copy of any predicate:

- **`mtn/feed/feedSafety.ts`** — the SINGLE source of truth for
  sensitive/NSFW. Two equivalent forms: Postgres SQL predicates
  (`sensitiveExcludeSql`, `nsfwHashtagExcludeSql`, `discoverySafeSql`) for
  query-level exclusion, and in-memory predicates (`isSensitivePost`,
  `isSfw`/`isDiscoverable`, `filterDiscoverable`) for already-fetched rows.
  Feeds, ranking, Trending, search, notifications and the OG web shell all
  import from here. Per-user `privacy.showSensitiveContent` (default
  `false`) makes it viewer-conditional. `requiresContentWarning` is the
  WIDER gate (sensitive OR a federated CW) for surfaces that cannot render
  a warning at all — an unfurl, a plain-text notification preview; feeds
  keep the narrower `isSensitivePost` because their client shows a spoiler.
  `showsSensitivePost` reads a HYDRATED post together with every post it
  embeds, so a boost or quote of a sensitive post is withheld like the post
  itself from a viewer who has not opted in. It never withholds the viewer's
  own post, boost or quote. It judges hydration's `metadata.isSensitive`, which
  is `isFirmlySensitivePost`: the same signal the app covers on.
  Timelines outside `/feed/mtn` (custom feeds, hashtag, topic, list, public,
  nearby and remote-actor posts, the pinned post) apply it through
  `services/moderation/safety/sensitiveGate.ts`. Post detail, replies, thread
  continuations, a post's quotes and saved posts (`/posts/saved`) are explicit
  reads and rely on the app's cover.
- **Discovery is stricter than covering.** `isSensitivePost` and its SQL form
  count every tag on `NSFW_HASHTAGS`. `isFirmlySensitivePost` counts only
  `EXPLICIT_ADULT_HASHTAGS`: tags with an everyday meaning (`cam`, `tits`,
  `sex`, `escort`…) keep a post out of recommendations but neither cover it nor
  withhold it, and neither does the classifier verdict those tags alone produce.
- **A viewer's own posts.** Search and the engine's `safety` filter never drop
  them. A recommendation source that excludes sensitive posts in its own query
  (For You, Explore, videos, media, popular, the social and related sources)
  still excludes the viewer's own, deliberately: those pages recommend what to
  read next. So does a custom feed built on such a source, or one that composes
  `excludeSensitive`.
- **`noContentWarning`** (`engine/filters`) is a RECOMMENDATION rule rather
  than a safety one, which is why it is a separate filter module and NOT a
  widening of `isSensitivePost`: a CW says how to PRESENT a post, not that it
  is NSFW, and widening that predicate would hide CW'd posts from Following,
  search, notifications and unfurls all at once. Mention does not RECOMMEND a
  post its author asked to be shown behind a warning — and never hides one
  from a reader who chose its author. **The followed-author exemption lives
  inside the predicate**, not in which feeds list the module: that is what
  makes the rule a no-op on Following BY CONSTRUCTION rather than by every
  definition remembering not to opt in, and what lets it sit safely on the
  hashtag / topic / trend / lane feeds, which have no trusted lane to scope it
  by. The reader's own toggle is `feedTuning.forYou.noContentWarning`.
- **`services/moderation/safety/muteWordMatcher.ts`** — the pure compile/match for
  muted words, honouring `targets` (`content`/`tag`) and `actorTarget`
  (`all`/`exclude-following`).
- **`services/moderation/safety/viewerSafety.ts`** — the ONE read path for both viewer
  preferences; soft-fails toward the safe default.
  `services/feed/viewerFollowGraph.ts` owns the Oxy ∪ federated follow union both
  feeds and `exclude-following` mutes read.

- **A profile's own tabs** (`author|<id>|<filter>`, a lane's `lane|<id>`;
  `isProfileTabFeed` in the feed controller) follow X's rule: the viewer's
  muted accounts, muted words and muted lanes thin timelines, search and
  notifications, never a profile the viewer opened, so they are not applied
  there. A block still removes the blocked account's posts (its profile
  answers the block itself). A signed-in adult is sent the tab's sensitive
  posts flagged, for the app's cover, whatever their opt-in; signed out and
  for a protected minor (`feedProfile: 'protected'`) they stay withheld.

Surface behaviour: search excludes sensitive at the QUERY level and drops
muted posts after hydration (cursor is taken from the UNFILTERED page
window, so a short page never skips a result). Notifications withhold the
preview/embed of a gated post but keep the row, and REMOVE a muted one
entirely — both only for posts the viewer did not author. OG unfurls emit
no `og:image` and none of the body for a gated post (a boost is judged
against its original too).

## For You Ranking (`FeedRankingService.rankPosts`)

`rankPosts` is the shared ranking path for presets that compute personalized
scores. Pre-scored sources retain their own score order.

- Candidates (`mtn/feed/feeds/forYouCandidateSources.ts`): multi-source,
  bounded, parallel — following, affinity, topic/language/region match,
  trending, global discovery (always SFW). A `preferredAuthors` entry admits its
  author to affinity (and to the gate's interest bypass) only from
  `minAffinityAuthorWeight`: a view creates no entry, and stored zero-weight
  entries are ignored.
- Follower counts: one rule for everyone. The author-authority and cold-start
  signals read Oxy's follower count, for native and federated authors alike. A
  federated account's origin total (`federated_actors.followers_count`) is shown
  on its profile and never ranks it.
- Signals (config in `packages/shared-types/src/mtn/config.ts`): author
  authority (bounded log-scale follower count), AI + deterministic
  quality/spam/toxicity (provenance-gated), engagement weights, diversity
  penalties (`sameAuthorPenalty`, `sameTopicPenalty`).
- The engine's enabled signal modules are authoritative: a preset that excludes
  engagement or affinity does not receive those multipliers implicitly. Safety
  penalties remain mandatory. Zero engagement is a neutral multiplier of one;
  positive engagement adds a logarithmic lift, so new posts can still rank on
  freshness, quality and relevance.
- Session pages select membership jointly (`selectRankedPage`), preserving the
  author cap before applying the discovery-share target and spacing the chosen
  authors. If concentrated trusted inventory makes both constraints impossible,
  distinct discovery authors take priority over the trusted-share target.
  Same-author overflow fills only an otherwise short page. Deferred candidates
  stay in session state for later pages; only the selected page is hydrated.
  The stateless score-cursor fallback keeps its existing page-window rerank.
- `trustTierBoost` (opt-in) lifts by the author's Oxy standing
  (`new` → `verified`, read from the cached account summary). Lift-only, and
  neutral for an unresolved author — `restricted` accounts never reach Mention at
  all, so absence means "not resolved", never "badly behaved", and a penalty keyed
  on it would fall on cold caches rather than bad accounts.
- Never-blank fallback: when the unseen pool is exhausted (seen-set 1000
  cap / 30-min TTL), ForYou falls back to `fetchPopular`.
- Surface-aware engagement: likes/saves/boosts from the Videos feed dampen
  author affinity but boost topic + post-type affinity. `Like.source` is
  persisted.
- For You and Videos rank topic affinity by the strongest matching learned
  topic or hashtag. Topic IDs and legacy names can both match. A match provides
  a bounded lift, so repeated tags and duplicate classification evidence
  cannot accumulate extra weight.
- `userBehavior` context is loaded in `feed.controller` on every ForYou
  request — affinity and preferred-topic signals were dead without it.
- Viewer languages: `loadViewerLanguages` (`utils/viewerLanguage.ts`) reads
  the viewer's Oxy account languages from their owner profile (`users.me()`,
  with the request's own credential) — for `loadViewerFeedContext` and for
  every other hydration alike; Oxy's public profiles carry no languages, so the
  per-author summary cache cannot supply them. Cached per viewer in Redis
  (`viewerlanguages:v1:<id>`, the summary TTL as a safety net) and evicted by
  `userInvalidationSubscriber` on Oxy's `oxy:user:invalidate`, so a warm viewer
  costs no Oxy call and a reorder applies on the next request. They
  are BCP-47 LOCALES (`es-ES`), while `postClassification.languages` are
  ISO 639-1 base codes (`es`), so `languageMismatchPenalty` compares on the
  BASE subtag via `getBaseLanguage`. Empty on either side ⇒ neutral.

Discovery membership is stricter than chosen-content presentation. Every lane
inside For You — including candidates from followed authors and subscribed-list
members — plus Videos, Media, Explore and their popular fallbacks applies the SQL
language predicate before spending candidate caps. Trust can exempt a followed
author from discovery-quality gates, not from readability in a recommendation.
The standalone Following/List timelines and profile pages do not hide a post
merely because its language differs: there the reader chose the destination.
They still receive corrected language and rendition metadata so translation and
presentation behave correctly.

A post is readable when it was written in one of the reader's languages
(`postClassification.languages`) or has a machine translation into one
(`posts.translated_languages`, kept from the post's `machine` renditions). A
reader whose only language is Spanish therefore gets an English post that
someone already translated into Spanish, served in Spanish. The ranking's
language penalty and boost apply the same rule (`readableInViewerLanguages`).
Translations are made only when a reader asks for one; the feed never
translates on its own, and an edit drops them.

The language filter describes the post text, not speech or text embedded inside
video frames. Mention does not transcribe audio or OCR video as part of feed
selection.

### Audience languages

An author can target a post at languages (`posts.audience_languages`: base
subtags, plus `zxx` for no linguistic content and `und` for everyone), through
`audienceLanguages` or a Mention Watch film's audio (`filmSlug`) on create,
thread and update, and through the MCP tools. An untargeted post (NULL, almost
every post) is read exactly as above. A targeted one is shown by its audience
alone, on every lane, chosen or discovered, and in search:

- a reader whose languages are unknown sees it, like Watch's listing rule;
- its author always sees it (the author, a channel post's writer, or an
  accepted collaborator; a pending invitee is not one), discovery lanes included, except the engagement
  scans (popular, trending, the popular video and media lanes, top replies),
  whose side table holds no author (see below);
- `zxx` or `und` shows it to everyone, whatever its caption is written in;
- otherwise only a reader with a listed language sees it. A machine
  translation into the reader's language does not admit it.

A repost or quote of a post targeted away from the reader is hidden with it,
and so is the context thread slicing fetches (a reply's parent, a reposted
reply's parent, a thread's continuations), as on `GET /lists/:id/timeline`.
The discovery-language switch does not turn an audience off: with it off,
`discoveryLanguageSql` and `audienceWithoutLanguageFilterSql` still state the
audience. Every source states this in SQL inside its LIMIT (`audienceSql` on chosen
lanes, `viewerLanguageSql` on discovery lanes, `readerLanguageKeys` over
`post_engagement_ranks.languages`, which the trigger fills with the audience,
or `*` for everyone, `drizzle/0241`), and the engine applies the same rule to
every candidate of every definition. Saved posts, a profile and a direct link
never hide a targeted post. Signed out, the app sends the reader's languages as
`?langs=`, which also keys the anonymous feed cache; that list applies whole, as
on Watch, where the `Accept-Language` fallback keeps its three-language cap. Targeting changes who is
shown a post here, never who receives it: it federates as before.

The engagement scans keep no author exception because the banded read rejects
a candidate inside `post_engagement_ranks`' covering index, before any join to
`posts`, and that table carries no author: the exception would need an author
key in both of its indexes (a rebuild of a multi-million-row table) or a
per-request list of the reader's own targeted posts (an unbounded owner scan on
the hottest lanes), and stating it on one read only would break the
single/banded equivalence `popularEngagementBands.test.ts` holds. The shared
candidate windows (topic and video hints) hold no reader either, so a reader's
own targeted post reaches those lanes only through their exact queries. The
author still sees it on their profile, in Following and through its link.

`posts_audience_languages_gin` is built `CONCURRENTLY` by the migrator right
after the migrations (`packages/backend/src/db/concurrentIndexes.ts`), not by a migration: its column
is new in the same release, so it could not be built out of band first.

### Watch and Clips

The Watch shelf uses the open post's classified topics, hashtags, and author
to retrieve and rank related landscape videos inside a bounded recent media
window. General landscape videos can fill the page when related inventory is
sparse or the contextual query times out. The feed applies the viewer's
language and recommendation eligibility and checks permission to read the
anchor before retrieving suggestions. Contextual ranking uses public,
published anchor metadata. A shelf request returns one page.

A tap on a post's video opens it by its stored shape (`isClipsVideo` in
`shared-types/src/videoKind.ts`, the app's `videoOpensInClips`): at least
`CLIPS_MIN_HEIGHT_TO_WIDTH` (1.1, the line Oxy labels a file `portrait` by) as
tall as it is wide opens in Clips, anything else, square included, in Watch.
The watch page's default video and the canonical page read the same line: a
post with a video that is not tall is canonical at `/watch/<id>`, a post whose
videos are all tall at `/clips/<id>` (`canonicalVideoKind`), and the video
sitemap lists each at its canonical page. Watch's catalog stays landscape-only.

A GIF-like video (`isGifLikeMedia`: shorter than 10 s, at most 320 px on its
longest side, under 48 kb/s, an animated image turned video, or with no audio
track; each signal abstains when its fact is unknown) is never recommended: every Videos lane,
Clips and Watch's suggestions hold a 10 s duration floor in their media rule
(`videoDurationFloor`) and drop the other GIF-like videos with the
`notGifLikeVideo` filter, whatever floor or orientation a request asks for. The media resolver marks it
`gifLike` on the wire, and the app plays it in its post like a GIF (muted,
looping, its tap opening neither Watch nor Clips) and draws no video card for
it. The thresholds are named constants in `videoKind.ts`. The audio track is
Oxy's probe (`hasAudio` in `by-ids`), stored as `post_media.has_audio`.

The Videos feed (Clips, and Watch's suggestions) ranks a blurry video a little
lower: `lowResolutionPenalty` reads the short edge of the post's sharpest video
from its stored width and height, 0.8 under 360 px and 0.9 under 480 px
(`MtnConfig.ranking.optInSignals.lowResolutionPenalty`). A video whose
dimensions were never stored is not penalised.

Watch and Clips report foreground playback summaries separately from viewport
dwell. Watch measures playback while its detail page is focused. Clips measures
clips shown in its feeds. A summary includes active time and first-pass progress
through the media. Use reported exposures as the denominator for qualified
plays, completion, and early swipes in Clips. Compare the rates within each
duration band.

A summary also names its post, and the server folds it into that video's
retention (`recordVideoRetention`): its views, the sum of their watched shares
and its completions, counted once per reader at their highest share, and only
for another reader's public, published post. These are anonymous counts in
Redis, like a view counter; the per-reader progress that dedupes them expires
and goes with a cleared history or an erased account. No raw row is kept. The
same counts feed one aggregate per duration band, the prior. The Videos feed's
`videoRetention` signal reads a video's share and completion rate smoothed
toward its band's prior as if it had 10 more views at it
(`MtnConfig.ranking.optInSignals.videoRetention`), so a video nobody has
watched yet ranks exactly neutral and moves only as its own views come in. A
history position does not count toward retention (it follows seeks); it feeds
the co-watch graph.

### The Videos lanes with a reader language

The language predicate is two array overlaps with their own GIN indexes, and
Postgres may drive a video lane from them: every post in the reader's languages
is read before the page, so the cost grows with the language, not the page. On
2026-11-29 the anonymous Videos feed (`popularVideos`) answered `en` in 1.8 s,
`de` in 11.6 s and `es` with `503 FEED_SOURCE_UNAVAILABLE` at the 15 s statement
timeout. `engine/sources/videoLanguageWindow.ts` bounds both lanes:

- The bounded form takes the newest 5,000 qualifying videos from
  `post_media_video_chrono_idx` (after the seen set), probes those posts by id
  and applies the language there. Its cost does not depend on the language.
- `videos` (chronological) runs the bounded form first: a full page from it is
  the page the unbounded statement returns. An underfilled window (a rarely
  posted language) runs the unbounded statement under a 4 s budget and keeps the
  short page if that runs out.
- `popularVideos` (engagement order) runs the unbounded statement first under the
  same budget, so a language that finishes keeps the all-time order. One that
  does not is ranked **within the window**, and that process goes straight to the
  window for those languages and media filters for 10 minutes. Its pagination
  ends with the window.

A reader with no language predicate takes neither path.

For signed-in readers with established topic interests, the Videos and Clips
presets also sample matching candidates inside the same bounded media window.
The sample is at most half a page, uses the ranking affinity threshold, and
matches hashtags, classification slugs and registered topic references. The
chronological source supplies the regular pool and keeps its continuation.
The topic source runs once per stored ranked session, with a 750 ms statement
budget. A failure or timeout in the topic source leaves the regular pool available.

MCP feed tools accept an optional explicit `lang` tag. Their delegated Oxy client
does not expose the owner-profile language read: without a warm viewer-language
cache or an explicit request language, readability is unknown and language
filtering abstains. This differs from the app, which sends its current locale.
The tool does not infer or change account languages; a stored account language
set, when available, still takes precedence for discovery membership.

Anonymous Media starts with the same fresh primary source and ranking as the
signed-in surface. After that source and its pending candidates are exhausted,
it continues into the existing popular-media inventory without scoring that
fallback twice. Both persisted sessions and the stateless outage path retain
this ordering. Signed-in Media and anonymous Videos keep their existing
fallback policies; older media remains eligible in the fallback.

Explore remains pre-scored in SQL rather than running the full ranking service.
Its recency decay uses PostgreSQL's double-precision `power` overload for both
operands. Casting only the completed score leaves `power(0.5, numeric)` doing
arbitrary-precision work across the full candidate window. Ranking revision 4
separates these scores from old numeric-power boundaries through the existing
stateless cursor check, session binding and anonymous cache namespace. Existing
cursors receive `410 FEED_CURSOR_EXPIRED` and the client refreshes the feed;
other feeds retain their ranking revisions. The mathematical formula, discovery
filters, frozen window, candidate count and score/ID ordering are unchanged.
See [the production query measurements](audits/2026-11-16-explore-decay.md) for
what was measured and its limits.

Explore's candidate read scores a day of public originals, and the cost of a
cold build is the disk read of those posts, not the scoring: seconds when the
blocks were read recently, 17 to 25 s when the shared database evicted them
(2026-11-26). The anonymous-feed cache keeps no copy of a key idle for 15
minutes, so that reader paid the whole read. `ExploreWarmer` runs the same
`exploreSource` candidate read every 4 minutes on the scheduler leader (behind a
cluster-wide Redis lock) so the blocks stay resident for every language; it
logs one `[ExploreWarmer] Warmed …` line per run.

The warm-up cannot help while the database is out of I/O: on 2026-11-26 and 27
it failed, rested, and a cold build ran past the app's 15 s request timeout, so
a language nobody had read for 15 minutes showed no posts at all. Explore's
anonymous first page is therefore kept for a day (`anonKeepSecondsFor`), still
fresh for only 5 minutes: a reader after a lull is answered at once with the
last page built, re-authorized on read, while one request rebuilds it. Past the
ranked feed session's lifetime (less five minutes) the kept page is served
without its continuation, whose session has expired. Cursor pages keep the
default 15 minutes.

An identity projection (an actor's posts moving to another Oxy user) marks every
anonymous page stale (`markAnonymousFeedsStale`) instead of deleting them: none
is served as fresh again, but each stays the stale page of last resort, and a
stale read re-hydrates any post whose owner moved.

It now excludes explicitly hidden/muted/blocked authors before source caps and
applies the existing hidden-topic multiplier to canonical topics and hashtags
before its score keyset. Old Explore score/session cursors restart with typed
410 after this score revision. This corrects negative-intent handling, but does
not add semantic diary classification or activate the shadow discovery gate;
general recommendation quality still requires evaluation against owner labels.

For You and Explore also exclude a standalone decimal-digit text body from
recommendations when it has no reply/thread/quote/boost context, links, media,
poll, article or other structured content. This is a narrowly calibrated rule,
not a minimum text length. It changes neither import admission nor Following,
profiles or search; discovery sources remain enabled.

### Following ordering

`feedSettings.following.sort` persists `chronological` (the default) or
`relevance`. Both use the same followed accounts, subscribed lists and community
memberships; relevance adds ordering, not discovery or a popular fallback.
`sort` is a per-request override only for the Following descriptor. Following
Direct always remains chronological. The existing feed settings screen owns
the preference, and successful saves invalidate only that viewer's relevant
cached feeds.

Following (including Direct and relevance), Mutuals, List and Saved honor an
explicit sensitive-content preference while retaining privacy/ACL checks.
Hashtag, Topic, Trend and Lane keep their SFW/content-warning discovery policy;
the existing Author/profile path is unchanged by this adjustment.

### Ranked pagination sessions

Ranked presets opt into opaque `fs1:` continuations when Redis is available.
Session state stores candidate IDs, scores, source cursors and delivery history,
never post bodies. It is bound to the viewer, definition, selection settings and
page size. Each page reloads pending posts and reapplies current filters and
hydration privacy checks. Recency and the initial seen set are pinned; live
content, safety and newly gathered engagement can still change a retried page.

Sessions expire 30 minutes after creation and scan at most 5,000 distinct IDs.
Redis atomically retains the latest three immutable continuation snapshots per
session, so deep scrolling cannot accumulate quadratic historical state. Older
snapshots, missing Redis state, incompatible bindings and exhausted budgets
return HTTP 410 with `error.code = FEED_CURSOR_EXPIRED`. The client replaces the
feed with page one once, scoped to the current viewer and descriptor; a failed
restart does not create an automatic retry loop.

Source progress is independent of what was selected or filtered. Bounded scans
can return an empty page with a continuation. A failed source remains resumable,
and overlapping source windows do not imply exhaustion. Page one falls back to
stateless pagination when Redis is unavailable. Existing popular fallback
cursors remain valid; incompatible old personalized score cursors restart
through the same typed 410 contract after the scoring change.

Older clients do not perform the new automatic 410 restart. Their existing
pull-to-refresh requests page one without a cursor (both SQLite and memory
paths), so manual refresh recovers after an incompatible or expired cursor.
Ship the client recovery alongside the backend when possible; an older installed
mobile client may show a pagination error until the reader refreshes. This was
verified in the prior client source, not on a physical device.

## Profile bell as explicit interest

The profile bell's existing `post_subscriptions` edge is an explicit author-interest
signal in For You. It remains separate from following and notification delivery.
Only the authenticated viewer's subscriptions are loaded, only for For You;
accepted coauthors count, pending invitations do not. A bounded candidate source
supplies recent public, published posts from those authors even without a follow.
It retains the usual language, visibility, seen-state and pinned-clock constraints.
The source scans a 72-hour horizon, using the session source cap (at least ten,
otherwise page size), or the existing 60-candidate cap on the stateless path.

`activitySubscriptionBoost` multiplies eligible scores by at most 2, with a
24-hour half-life for the extra boost and no boost after 72 hours. These are initial
product bounds, not experimentally optimized values. Explicit negative feedback
and sensitive/spam penalties neutralize this boost. Existing eligibility and author
diversity selection still apply; the bell cannot promise top placement or a feed
monopoly. Bell matches are trusted relationships for discovery-only quality gates,
including accepted coauthors first found through another source. Shell coauthor
membership uses one candidate-bounded database read, not one read per post.

Following chronology, other feed presets, import admission and autonomous discovery
are unchanged. A bell does not grant followers-only/private access. The For You
continuation binding includes the viewer's subscription set, so changing it
invalidates stale continuation state. Negative author/topic feedback and the
existing request privacy exclusions are canonicalized into ranked-session
binding too, so a newly hidden or muted interest cannot retain frozen priority.
Bell matches carry eligible author IDs: an excluded accepted coauthor cannot
provide a boost or discovery-quality exemption merely because the primary author
is otherwise eligible. Successful profile toggles and settings
removals refresh that viewer's For You cache; failed writes do not. Profile state
and asynchronous results are scoped to the current account. Settings removals
capture their originating viewer, recheck the authoritative SDK runtime before
service dispatch, and cancel pending transport work on an account change using the
supported abort signal. Cancellation cannot undo a write already accepted by the
server.

## Feed Interstitials (Recommendation Cards)

Suggested users / custom feeds / starter packs spliced between post slices —
a horizontal carousel of cards on every screen size (Bloom `Carousel`: swiped
on touch, arrows beside the title on wide screens). People are vertical tiles
(`SuggestedProfileCard`: avatar, name, bio, Follow), not list rows
(`packages/frontend/components/Feed/interstitials/InterstitialShell.tsx`).

- The server sends PLACEMENT, never content.
  `SlicedFeedResponse.interstitials?: FeedInterstitialSlot[]`
  (`{key, kind, afterSliceKey}`) is planned by
  `packages/backend/src/mtn/feed/interstitials/planInterstitials.ts` — pure,
  synchronous, zero I/O. Wired at the tail of `MtnFeedController.getFeed`,
  gated on `currentUserId` so nothing personalized reaches `anonFeedCache`.
  The client fetches each card's content lazily from `/recommendations`,
  `GET /feeds/marketplace`, `GET /starter-packs`.
- Mix adapts to follow-graph density — config-only,
  `MtnConfig.feed.interstitials`: `allowedDescriptors`
  (`for_you`, `following`, `explore`), `coldMaxFollowing: 20` /
  `denseMinFollowing: 150`, per-temperature `positions` (slice indices) and
  `rotation` (kind order), `densePageInterval: 2`. Cold graph leads with
  `suggestedStarterPacks`, early (slice 3); dense graph mostly
  `suggestedUsers`, gated to every other page.
- Exclusions: `GET /feeds/marketplace?excludeSubscribed=true` and
  `GET /starter-packs?excludeUsed=true`. Oxy's scorer already excludes
  accounts the viewer follows.
- Dismissal is per-card, in-memory only (returns on refresh) — deliberate,
  matches Bluesky. No server-side dismissal state.
- The PROFILE feed carries its own card — `kind:'similarAccounts'`, the
  only kind that sets `subjectId`. Planned by the same `planInterstitials`
  but on a separate path, deliberately OUTSIDE the graph-temperature model:
  that model asks how much bootstrapping the VIEWER needs, while this card
  is about the feed's SUBJECT. The card is DROPPED on the viewer's own
  profile.
- Card telemetry is counters-only —
  `POST /feed/mtn/interstitial-events`. It must never go through
  `trackFeedInteraction` / `POST /feed/mtn/interactions`: that path
  requires a `postUri` and feeds POST ranking, so card engagement sent
  there would corrupt author/topic affinity with engagement that never
  touched a post. One metric,
  `feed_interstitial_events_total{kind,event,descriptor}`; `descriptor` is
  the BASE token (`author`, never `author|<id>`) validated against
  `isValidFeedDescriptor` precisely because it becomes a label. Anonymous
  viewers 200 no-op (never 401).

## Feed API plumbing

- **`ChronoCursor.applyToQuery` no longer exists** — every chronological list (feeds, notifications, search, likes, follows, …) pages through the one opaque `(createdAt, id)` cursor and row-comparison keyset in `utils/chronoCursor.ts`, which has no query-object-mutation footgun to warn about and still decodes every cursor format a list minted before. `posts.id` is `text` now, not `_id`; never sort or page a chronological query by id alone (see `docs/architecture.mdx` § PostgreSQL — the only store).
- **FOUR field projections feed hydration** (`mtn/feed/FeedAPI.ts`, `controllers/feed.controller.ts`, `services/posts/ThreadSlicingService.ts`, `routes/search.ts`). A field missing from one hydrates `undefined` with no error.
- **Any surface INCLUDING boosts must pass `maxDepth: 1`** or boosts render blank.
- **`hasMore` comes from the overfetch flag**, never `slices.length >= limit`.
- **Never put a non-post inside `slices[].items`** — `flattenSlicesToItems` pushes `item.post` unguarded. Interstitials (planned in `mtn/feed/interstitials/planInterstitials.ts`) are a top-level field, anchor by `_sliceKey`, and must never report impressions or go through `POST /feed/mtn/interactions`.
- **Never block the feed response on remote link-preview or image fetching.**

## Feed Performance

- Hydration author-batch: `buildUserMap` (`services/posts/postHydration/authorMaps.ts`)
  batch-resolves authors via `oxyServices.getUsersByIds`.
  `services/accounts/userSummaryCache.ts` caches the raw canonical Oxy `User` (as
  `PostUser`) + followerCount and the other ranking-side account facts in
  Redis (key `usersummary:v7:<id>`, 10m TTL); `invalidate()` evicts on
  federated-actor re-resolve and on Oxy's `oxy:user:invalidate`. Those facts are
  RANKING-side (`CachedUserSummary`) and deliberately never ship on the
  `PostUser` DTO. In front of Redis each task keeps a bounded (5,000 entries)
  15-second copy of what Redis returned; `invalidate()` clears it, and the
  invalidation subscriber runs on every task, so an Oxy identity change clears
  it everywhere.
- Stateless ranked pages thread-slice only the top `2 * limit + 1` candidates
  (`sliceTopWindow` in `FeedEngine.ts`), doubling the window only when it folds
  into too few slices to fill the page and say whether another follows. Slicing
  reads every candidate's thread children and parents, and a slice depends only
  on the candidates above it, so the page is the same as slicing the whole pool.
  Session pages slice their bounded pending pool before joint membership
  selection so deferred candidates remain available for later pages.
- For You candidate shells carry the `posts` row they were assembled from;
  `hydrateSlices` completes the page's shells from those rows
  (`completeShellRecords`), reading only the child tables instead of selecting
  the page's posts a second time.
- A post record is one wave of round trips: `loadPostRecords` reads `posts` and
  every child table (the variant tables through a subquery) at once. Reply
  parents, the web shell's `/p/:id` post and its SEO replies come through the
  viewer-agnostic post-record cache (`services/posts/postDetailCache.ts`) that
  `/feed/item/:id` already used.
- View counts: `services/engagement/feedViewCounter.ts` (Redis SET NX EX
  `viewseen:<postId>:<viewerId>`). Frontend reports impressions via
  `main:packages/frontend/utils/feedTelemetry.ts`.
- Instant post-detail: memory-mode feeds seed the shared post cache
  (`postsStore.cachePosts`) in `useFeedState`; `app/(app)/p/[id].tsx` paints
  from cache + background-revalidates (`revalidatePostById`).

Hydration loads viewer languages, author settings, privacy lists and the follow
graph concurrently, then resolves channel authority after those inputs settle.
Privacy failures still reject hydration. Authors and declared mentions share one
identity batch; unresolved mentions stay in the request-local map so each post or
language variant cannot retry the same failed identity. They never enter the
shared identity cache, so the next request can retry.

The regression harness uses real PostgreSQL rows and a 40 ms simulated identity
service round trip. Run from `packages/backend` with `TEST_DATABASE_URL` configured:

```bash
bun run test src/__tests__/services/postHydrationLatency.test.ts --reporter=verbose --disableConsoleIntercept
```

On a 20-post page with distinct authors and mentions, the measured cold hydration
latencies before/after this change were 124/82 ms (anonymous), 209/88 ms
(authenticated), and 87/46 ms (preloaded feed context). Identity batches fell
from 2 to 1, 3 to 2, and 2 to 1 respectively. Warm pages made no Oxy user-summary calls.
These are controlled local measurements, not production latency guarantees;
the tests enforce batching and concurrency rather than wall-clock thresholds.

The production web export was also exercised in Chromium against a local MTN
controller and migrated database, with simulated Oxy identities, at 1440 px and
390 px widths. Cold app first-row times were 1260/1211 ms; reloads were
1026/1011 ms. Both layouts fetched and rendered the next page without script
errors. This verifies the changed backend's browser integration, not native-device
or production-network performance.

## Reader languages from Oxy

Authenticated feed requests read the viewer's ordered `languages` through the
session-scoped SDK `users.me()` call. Oxy's public `/users/by-ids` projection
omits this preference, so the shared author-summary cache cannot supply it.
The owner ID must match the feed viewer, and the private response is not stored
in that public cache. Feed loading, custom feeds and the new-posts check use
this same reader-language loader.

All account languages participate in discovery eligibility (any base-language
overlap). The three-language cap applies only to request-header/query fallbacks,
not the Oxy account list. If the owner read is unavailable, the request languages
remain the fallback. Following sources intentionally preserve posts from accounts
the reader follows, regardless of language.

## Subject-specific account recommendations

Welcome and topic suggestions use the public, classified post projection from
the last 30 days. The query checks up to 2,000 matching posts, groups them by
author and requires two distinct UTC dates. A child topic and its aliases
count once on a given day. Activity saturates at seven distinct days, with
a separate freshness component that falls to zero after two weeks. Only the
in-flight public aggregate is shared across concurrent requests. Each reader
gets separate visibility, negative feedback and relationship checks.

The account module in `packages/backend/src/services/accounts/accountExpertise.ts` scores the
shortlist locally. It uses up to 1,000 characters of public description and
the federation actor type when available. It distinguishes account type,
multiple self-described professions and specific subjects. These are hints
for ordering results, never public credentials. An author covering news can
also qualify for journalism with supporting profile evidence. A narrow
interest like astronomy favors direct evidence over a generic science title.

Ethos by Oxy contributes at most 0.15 from the existing Oxy response. When
`QUALITY_SIGNALS` is set to `enforce`, recommendations also use the existing
account notes and standing jury rulings in a batch. Missing evidence is
neutral. The same Ethos and quality adjustments apply to general
content-affinity boosts. No profile text, per-account labels or embeddings
are persisted by this calculation. No external classifier is involved.

The optional daily topic description job considers topics with at least 25
posts and missing descriptions. Its default batch is five, with an output
budget of 100 tokens plus 240 per name. The [spam review](./jev-shadow-evaluation.md)
has its own budget and eligibility rules.

## Repeated noise in recommended text

Ranked recommendations apply a soft multiplier to text dominated by
pictographs or blocks, repeated stacks of combining marks, a single word
repeated throughout, link dumps with almost no context and URLs that put a
domain in the username field. A regular URL, an accent or a language is
insufficient. Code blocks, titled or structured posts and media captions
are exempt from the text check. The same disguised-link check feeds the
local spam score during ingestion.

When a batch contains suspicious text, up to five authors join the existing
cached history read after image checks. The history covers up to 30 public
originals from the latest 60 public posts. At least six originals and a
strict majority showing those patterns are required to lower an author's
weight. The maximum account reduction is 30%. A single additional count
travels with the expiring history, with no new database table or post copy.
Account recommendations can reuse a warm local reading without fetching it.

These signals apply to discovery, leave the reader's chosen accounts alone
and never remove posts. The popular fallback moves affected items to the end of their
current page after computing the cursor, preserving pagination. The rules measure presentation and repeated behavior. They
make no judgement about the truth of a claim.
