# Deterministic multilingual trends

Only posts whose author's profile is public count toward trends, stories and
the excerpts the labeller and the trend summary read
(`openAudienceAuthorSql`, `db/userProfile/profileAudience.ts`). A private or
followers-only profile's posts are for its followers, and a trend is shown to
everyone.

Mention detects stories without generative AI, embeddings, translation calls or
provider inference. Author-written terms and hashtags propose a trend; corpus
statistics decide whether it is unusual; a reviewed alias registry joins known
spellings across languages; co-occurrence joins event-specific terms; and
synchrony joins the names of one story that are not written in the same posts;
and name fragments join a short form to the fuller name it belongs to.

## Identities

- A **term** is normalized text an author wrote and remains retrieval evidence.
- A **concept** is a reviewed, language-independent identity. Unknown terms stay
  unresolved rather than being guessed.
- A **story** is one batch's coherent group of terms. It is temporal.
- A **topic** is the stable Oxy registry category. Mention never creates one
  from arbitrary extracted prose.
- A **cashtag** is a symbol of the cashtag registry (`CASHTAG_REGISTRY`,
  `packages/shared-types/src/cashtags.ts`). Every alias it lists (`$FAIR`,
  `⊜FAIR`, `#FAIR`, `#FairCoin` and the word `FairCoin`, any case, on word
  boundaries) is extracted as its one term, `$fair`, and none of them counts as a
  term or hashtag of its own. It is measured like a hashtag (windows, ranking,
  per-author cap, a hashtag's author floor), never merged into a story, and stored
  as type `cashtag`, named by its symbol (`$FAIR`). The app draws it through the
  registry and opens it at `/search/$FAIR`.

Language and region are independent. A Spanish post does not imply Spain, and a
US author does not imply that a post is about the United States. Material
support classifies a story as `global`, `multilingual`, `regional`, `language`,
or `community`.

## Relationship admission

A literal pair needs the minimum shared-post count and both directional support
ratios. Clusters additionally require a directly supported anchor for every
member. This prevents `A ↔ B ↔ C` from merging when A and C share no evidence.
Reviewed aliases of one concept may link across languages without literal
co-occurrence, but both spellings must independently clear the normal volume and
author floors in the same window.

## Synchrony

Co-occurrence cannot see most of a big story: people write `Huang`, `Jensen` or
`Chinese` about one event without writing `Jensen Huang` beside them. After
co-occurrence, bursting terms (and the groups it formed) are joined when all of
these hold, measured over the same 48-hour window:

- their hourly **share of all posts** is strongly correlated (≥ 0.85). Shares,
  not counts: every term follows the network's daily rhythm, so counts alone
  correlate unrelated terms at 0.9+. Hours with too few posts, or under a quarter of a typical hour (the newest hour is still arriving), are ignored;
- they share at least 6 posts, and that is at least 20% of the smaller term's;
- both have a clear peak: at least 40% of their window volume falls in their busiest six hours (chronic subjects sit at 0.2-0.35, every name of a live story at 0.56-0.88). The peak is judged wherever it fell, so a story that peaked ten hours ago still joins;
- the row stays under 12 original terms.

It repeats up to three rounds, re-measuring the merged groups, because a
generic word (`Chinese`) sits beside no single name of the story but well
inside the whole of it. A namesake with a different shape (`Alice Huang`) stays
a separate row. `MtnConfig.trending.synchrony.enabled` switches it off; the next
batch recomputes every row from the posts, so no backfill is needed.

## Name fragments

A small story gives co-occurrence and synchrony too little to judge: `Mason` is
written about `Chris Mason`, `Hegseth` about `Pete Hegseth`, and the two
spellings share a handful of posts. One name is, however, literally a run of
words of the other, and that relation is trusted under three guards
(`MtnConfig.trending.nameFragments`):

- a fragment joins **one** fuller name, the one it shares the most posts with,
  and only when that name holds at least twice the runner-up's shared posts. So
  `Huang` joins `Jensen Huang` and not also `Alice Huang`, and `Carolina`, split
  between two states, joins neither;
- the fragment may be at most 3 times the fuller name's volume (`house` dwarfs
  `white house`: a word with many uses, not a short form);
- at least 20% of the fuller name's posts must also carry the fragment. Genuine
  short forms measured 28-73%, generic words inside a name 5-9%.

The relation is read with one targeted query whose self-join is limited in SQL
to pairs where one term's words contain the other's. Known limit: a generic word
that is a fragment of a name it really shares posts with (`open` and `us open`)
is joined too; it is harmless but noisy, and the share guard is what bounds it.

The graph exposes each edge's normalized strength and reason (`cooccurrence` or
`canonical-alias`) so every merge is auditable.

## Topic relatedness (proposed)

[Oxy ADR 0060](https://github.com/OxyHQ/oxy/blob/main/docs/adr/0060-universal-topic-catalog.md)
proposes one Oxy topic catalog and a derived table of related topics that every
product feeds with co-occurrence observations. Its scoring core lives here,
pure and storage-free: `services/topics/relatedness.ts`. A direction A → B is a
Beta posterior `(co + α) / (volume(A) + α + β)` (default α = 0.5, β = 49.5), a
pair is scored by its weaker direction, a pair needs at least 3 shared items,
each topic keeps its top 20, and one item contributes at most 8 topics (28
pairs). Nothing reads it yet; trends keep the admission rules above until the
ADR's rollout reaches them.

## Post membership and presentation

`trend_story_posts` materializes which posts belong to each stored story and its
deterministic relevance. It also records an evidence envelope: whether the
author term or hashtag matched, whether cached link title/description or the
quoted/replied-to post corroborated it, the link origins, mention count, and the
separate repost/quote/reply amplification counts. A trend feed uses these rows
when present and falls back to term matching only for history that has not been
backfilled.

Context is deliberately asymmetric. Only author-written text or a hashtag may
admit a post into a story. Link metadata, a quote target, or a reply parent can
raise confidence in that existing match, but cannot turn an unrelated post into
a political post. Reposts never count as independent authors; they are retained
as amplification evidence. Link HTML is never fetched by Mention: the bounded
Oxy preview cache remains the SSRF-safe resolver and a cache miss simply adds no
link evidence on that pass.

Trend rows keep their corpus-derived name and may carry reviewed localized
labels. `GET /trending?lang=es,en&region=MX` filters membership to trends whose
measured language overlaps the reader's set, then uses region as an ordering
preference. It may return fewer than the requested limit; unrelated foreign
terms are never padding. The only cross-language exception is a registry-resolved
concept with corpus evidence for `scope=global` (multiple languages and regions).
Rows with no measured language do not match a declared reader. No label is
machine-translated at request time.

Trend language comes from each post's canonical
`postClassification.languages`, not directly from an ActivityPub declaration.
Consequently, a baseline-classifier version bump and language backfill also
repair trend attribution; the next trend calculation consumes the corrected
post rows.

### One name, one row

A row's label is derived from the posts behind its term, so two terms can end
up presenting the same name (`chinese` and `jensen huang` both reading "Jensen
Huang" when most of their posts say the full name). A reader cannot tell such
rows apart, so the batch treats them as one story: rows whose presented names
match (case, diacritics and punctuation ignored) merge under the highest-volume
term, and that merged row is re-measured through the same counting pass. Volume
and authors are distinct counts over the union, never a sum. If the re-measure
fails or no longer clears the floors, the representative keeps its own numbers
and the duplicates are still dropped. Pure grouping lives in
`services/trending/trendIdentity.ts`; the merge in `trendItems.ts`.

## Topic screen

`GET /trending/topic?term=` answers what `/t/:topic` states about one trend,
from the latest batch: its label, when it was last updated, its volume, authors,
momentum and scope, its recent curve, the people posting about it most in the
window (public, open-audience, not sensitive), and the trends that co-occur with
it in the stored graph. Nothing is generated. A term that is not in the current
batch answers with the term alone, and authors are resolved only for a live
trend, so the endpoint cannot be used to list who posts about an arbitrary string.

## Backfill

After migrations, run:

```bash
bun run --cwd packages/backend backfill:multilingual-trends --dry-run
bun run --cwd packages/backend backfill:multilingual-trends --confirm=backfillMultilingualTrends
```

The job is idempotent. It applies the current deterministic term extractor to
all posts, decorates retained trend rows, upserts memberships and their current
context evidence, and publishes a fresh batch.

When the baseline language policy changes, run the separate post-language
backfill first so the multilingual trend job reads corrected inputs:

```bash
bun packages/backend/dist/src/scripts/backfillPostLanguages.js --dry-run
bun packages/backend/dist/src/scripts/backfillPostLanguages.js --confirm=backfillPostLanguages
```
