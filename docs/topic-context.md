# Topic context notices

A topic context notice is a card, marked **Context from Mention**, shown above
the results of a search, a hashtag, a trend or a feed that matches a configured
topic. It carries text, sources, optional figures (stats) and optional links to
the donation pages of organisations. It is not a post: it has no author and no
engagement actions, and it never changes how any post is ranked, moderated or
shown.

Everything it says is configuration. No text, figure, source or link is written
in code.

## Turning it on

Nothing is served unless **both** switches are on:

| Switch                  | Where                                                                                                                                                                                                                                                   | Default                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `TOPIC_CONTEXT_ENABLED` | the repository variable of that name, rendered into the backend task by the deploy (`deploy-aws.yml`, `deploy-backend-config.yml`; a behaviour switch, see [AWS deployment](./AWS_DEPLOYMENT.md#behaviour-switches)). Locally: `packages/backend/.env`. | `false`. Leave the variable unset in production until a topic is approved. |
| `enabled`               | the topic's own field in its JSON file                                                                                                                                                                                                                  | `false`                                                                    |

With either off, `GET /topic-context` answers `{ "topics": [] }`, every stat
endpoint answers 404, a stat's feed does not exist, and the app renders nothing.
The master switch is read on every request, so setting the variable and
redeploying the configuration (`deploy-backend-config.yml`) is enough, and
deleting it and redeploying turns everything off again.

### Turning a topic on

1. Review the topic file (below) with whoever owns the content.
2. Put it at `packages/backend/src/services/topicContext/topics/<id>.json` with
   `"enabled": true`, import it in `topics/index.ts` and add it to the list
   passed to `parseTopicConfigs`. This is a normal reviewed pull request, so the
   text, figures and links each have an author and a diff. A file anywhere else
   (a draft under `docs/`) is never read by anything.
3. Merge and deploy. The topic is still not served.
4. Set the repository variable `TOPIC_CONTEXT_ENABLED` to `true` and run
   **Deploy backend config**. The topic is served from that deploy, and the
   leader starts asking for its live figures (below) as it starts.

To turn it off: delete the variable (or set it to `false`) and redeploy the
configuration, or set the topic's `enabled` back to `false` in a pull request.

## A topic file

A topic is one JSON file, validated when the backend starts and by the tests
(`topicSchema.ts`). A file that does not validate fails the build, never a
reader.

```jsonc
{
  "id": "example-topic", // lower case words joined by - or _; part of the URL
  "enabled": false, // both this and TOPIC_CONTEXT_ENABLED must be true
  "defaultLocale": "en", // used when the reader's language has no text
  "match": {
    "terms": { "en": ["example-term"], "es": ["término-ejemplo"] },
    "hashtags": ["ExampleTag"],
    "surfaces": ["search", "hashtag", "trend", "feed"]
  },
  "content": {
    // one entry per language; each must exist for defaultLocale
    "en": {
      "title": "Example topic", // optional
      "body": "Example body text.",
      "asOf": "2026-01-02", // optional, YYYY-MM-DD, shown as "As of …"
      "sources": [{ "label": "Example source", "url": "https://example.org/source" }]
    }
  },
  "stats": [
    /* optional, see below */
  ],
  "donations": [
    /* optional, see below */
  ],
  "metadata": {} // review notes; never served
}
```

- **Text** is plain text. Anything containing `<` or `>` is refused rather than
  cleaned, so the wording a reviewer approved is the wording readers get. Every
  client renders it as text, never as markup.
- **Links** must be absolute `https:` URLs without credentials.
- **Languages** are resolved exact tag (`pt-BR`), then language (`pt`), then
  `defaultLocale`.
- The card's static strings ("Context from Mention", "Sources", "As of {date}",
  "Dismiss", …) come from the app's catalogs (`topicContext.*` in
  `packages/frontend/locales`), in every supported language.

### Matching

- Text is compared case- and diacritic-insensitively (`México` finds `mexico`).
- A term matches **whole terms only**: `example-term` is not found inside
  `counter-example-terms`. A phrase matches with any whitespace between its
  words. A term inside a longer run of letters never matches, which for scripts
  written without spaces errs towards showing nothing.
- `terms` are filed per language so they can be maintained per language, but
  **every list is matched against every query**.
- `hashtags` match the hashtag page being opened (with or without `#`, any case)
  and a `#tag` written inside a search.
- `surfaces` limits where the topic applies: `search` (the search text),
  `hashtag` (a hashtag page), `trend` (a trend's page) and `feed` (a custom
  feed's title).
- A topic with no terms and no hashtags matches nothing.

### Stats

Each stat is one figure shown in the card's row, as the profile shows its
counts: the number and its label, nothing else. Tapping it opens a screen with
the figure's attribution, the latest reports of its sources and the posts of its
source accounts.

A stat is either **fixed** (a `value`, with its `sourceName`, `sourceUrl` and
`asOf`, as below) or **live** (a `figure` of the topic's `figures`, below): a
live stat takes its value, source, link and date from the stored snapshot, so
none of them is written on the stat.

```jsonc
{
  "id": "example-stat",
  "value": 1234, // a number (shown compact, 1.2K) or a string shown exactly: "1,2 M"
  "label": { "en": "Example stat" },
  "headerText": { "en": "Example stat · Example Org · as of 1 Jan 2026" }, // optional; exact line shown above the feed
  "sourceName": { "en": "Example Org" },
  "sourceUrl": "https://example.org/stat",
  "asOf": "2026-01-01",
  "sourceAccounts": [{ "platform": "mention", "handle": "example-source" }],
  "keywords": [], // optional: only posts containing one of these words
  "reports": [{ "sourceName": "Example Reports", "rssUrl": "https://example.org/rss.xml" }],
  "dataSource": { "provider": "example-provider" }, // optional, see "Future updater"
  "proposed": {}, // optional, see "Future updater"
  "metadata": {} // review notes; never served
}
```

`value`, `label`, `sourceName`, `sourceUrl` and `asOf` are required. The screen
states the figure with its source (a link) and its date every time it is opened.

**Source accounts** are listed by `platform`:

- `mention`: a Mention handle (`example-source`).
- `fediverse`: a handle on another server (`user@example.org`).
- `x`: an X handle (`@example`). **X accounts are never fetched.** Their posts
  cannot be read here, so they are only shown as links to the account's page
  (`url`).

Only `mention` and `fediverse` accounts feed the stat's posts: the feed shows
**only posts those accounts published**, newest first, boosts excluded, the
usual safety filter applied, no ranking and no labelling. When a stat has no
readable account the screen shows its header, its reports and a "no posts
available yet" note with the links to the accounts' pages.

**Reports** are official [ReliefWeb](https://reliefweb.int) RSS feeds (any
`https` RSS feed validates; ReliefWeb's are what is configured). The server
fetches each feed and keeps it for 30 minutes; if a refresh fails the last good
copy is served, and a feed that has never loaded adds nothing. **Only the title,
date and link of each item are read and served**: no description, no text, no
image. Each row links to the item on ReliefWeb. A ReliefWeb feed's URL is the
RSS link of a filtered _Updates_ page, for example
`https://reliefweb.int/updates/rss.xml?advanced-search=%28PC180%29_%28S1503%29`
(country code `PC180`, organisation code `S1503`). Take the code from the
organisation's own ReliefWeb page, since similar names can be different
organisations.

### Donation links

```jsonc
"donations": [
  {
    "ngoName": "Example NGO",
    "label": { "en": "Donate to Example NGO" },
    "url": "https://example.org/donate"
  }
]
```

Each entry is a button below the text that opens **the organisation's own
donation page** in a new tab (or the in-app browser), under the heading
"Donate directly to the organization" and a note that Mention does not process or
hold donations. Nothing is rendered when the list is empty.

- **Mention handles no money.** There is no payment flow, no integration with any
  payment provider and no tracking of amounts or clicks beyond what the app's
  generic analytics already do.
- A stat is a figure from reviewed configuration. **A money stat must only show a
  total from reviewed configuration, never funds collected through Mention**,
  because Mention collects none. It is an ordinary stat with no special code.

### Dismissal

A reader can dismiss a card. The choice is kept on their device (per signed-in
account, and for signed-out readers too) for that topic **and that version of its
content**: the version changes whenever the text, a figure, a source or a link
changes in the reader's language, so an updated notice appears again.

## Live figures

A topic can state figures that come from a public API instead of being written
into its text. Today there is one series, `gaza` (killed, children among the
killed, injured), read from the Tech for Palestine summary API
(`https://data.techforpalestine.org/api/v3/summary.json`, no key).

```jsonc
"figures": {
  "series": "gaza",
  "sources": {
    // The seed row's source, and the API's. Each snapshot names its own.
    "ocha": {
      "name": { "en": "Gaza Ministry of Health, via OCHA" },          // {source}: the tile's attribution
      "citation": { "en": "Gaza's Ministry of Health, cited by the UN (OCHA)" },  // {citation}: the body's
      "url": "https://example.org/ocha-snapshot"                       // the stat's source link
    },
    "tech-for-palestine": { "name": { "en": "…" }, "citation": { "en": "…" }, "url": "https://…" }
  }
},
"stats": [
  { "id": "killed", "figure": "killed", "label": { "en": "…" },
    "headerText": { "en": "{killed} reported deaths · {source} · as of {date}" } }
]
```

**No figure is written in any served text.** Text uses placeholders, filled when
it is served, all from the **same** snapshot, so a notice can never contradict
the stat beside it:

| Placeholder                         | Is                                                                                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{killed}` `{children}` `{injured}` | the count, with the reader's thousands separator (`74.808` in Spanish, `74,808` in English)                                                                                   |
| `{date}`                            | the day it describes, as day, short month, year (`2 dic 2026`, `2 Dec 2026`): the killed day in the body, the stat's own day in a stat's text (the children day for children) |
| `{source}`                          | the snapshot source's `name`                                                                                                                                                  |
| `{citation}`                        | the snapshot source's `citation`                                                                                                                                              |

A placeholder nothing fills, or a stray brace, fails validation. The topic is
**not served at all** when no snapshot is stored or the latest one's `source` has
no entry in `figures.sources`: a figure is never shown without the words that
say who supplied it.

### Where the figures come from

Snapshots are rows of the `casualty_snapshots` table, inserted and never
changed. Each has a series, a source, the three counts, the day they describe,
when it was fetched and a hash of the answer.

- **The seed.** The migration inserts one row, from Legal's verified file: the
  OCHA figures of 18 Nov 2026 (children's breakdown dated 7 Oct 2026). While it
  is the latest row the notice says OCHA and those dates. Nothing reads a file at
  request time.
- **The sync.** The scheduler leader asks the API when the job starts, if no API
  snapshot is stored or the last attempt is more than six hours old, and then at
  most every six hours (it looks every half hour). It runs only while
  `TOPIC_CONTEXT_ENABLED` is on and an enabled published topic states the series,
  so nothing is fetched while the feature is off. It stores a snapshot only when
  the answer has the three counts as non-negative whole numbers and a calendar
  `last_update`. After the first one the notice says Tech for Palestine and the
  API's date.
- **When the API fails**, or answers anything else, nothing is stored and the
  latest stored snapshot keeps being served **with its own source and date**.
- **Reading** is the newest row by the day it describes and then when it was
  fetched, cached in each process for a minute.

Famine, malnutrition and displacement are not live: they stay fixed stats with
their OCHA and IPC figures and links.

## Future updater (not built)

Fixed figures change **only through reviewed configuration**. Nothing fetches or
publishes one automatically (the live figures above are the one reviewed
exception, for casualty counts). To leave room for an updater that proposes new
values from public data (OCHA/HDX and the like), a stat accepts two optional,
validated fields that are stored for review and **never served to clients**:

- `dataSource`: where the figure comes from, `{ "provider": "…", … }` with any
  further JSON keys (a dataset id, an indicator).
- `proposed`: `{ value, asOf, sourceUrl, fetchedAt }`, a value an updater found.

An updater would open a pull request that sets `proposed` on the stat, with the
fetched value, date and URL. A reviewer checks the source, then either moves
the values into `value`, `asOf` and `sourceUrl` (which changes the content
version, so dismissed notices reappear) or removes `proposed`. The published
figure never changes without that review.

## API

Public, no authentication, cached briefly at the edge, rate limited like the feed
routes in production.

- `GET /api/topic-context?surface=<search|hashtag|trend|feed>&query=&hashtag=&locale=`
  returns `{ topics: TopicContext[] }`: the enabled topics that apply, in the
  reader's language. `400` for an unknown surface or over-long input.
- `GET /api/topic-context/:topicId/stats/:statId?locale=` returns the stat's
  detail; `404` while off or unknown.
- `GET /api/topic-context/:topicId/stats/:statId/reports` returns
  `{ reports: [{ title, url, publishedAt, sourceName }] }`.
- A stat's posts are `GET /api/feed/mtn?descriptor=topicstat|<topicId>|<statId>`,
  the existing feed endpoint with a chronological definition built from the
  stat's readable source accounts (the `accounts` source, the `safety` filter and
  `keywordAllowlist`).

The response types are in `packages/shared-types/src/topicContext.ts`.

## The Palestine topic

`packages/backend/src/services/topicContext/topics/palestine.json` is the first
topic: the text, six stats, eight sources and three donation links supplied and
verified by Legal. It is published and `enabled: true`, so only
`TOPIC_CONTEXT_ENABLED` decides whether it is served. See
[its notes](./topic-context/README.md) for what it contains, what is
deliberately missing (match terms) and Legal's internal notes.
