# Topic context notices

A topic context notice is a compact block shown for a search, a hashtag, a trend
or a feed that matches a configured topic: inside the title header of a hashtag
or trend page, above the results elsewhere. It is not a post: it has no author
and no engagement actions, and it never changes how any post is ranked,
moderated or shown. A reader cannot close it.

It shows, and only shows:

- the topic's `body`: one short sentence;
- its first three stats, in configured order, each opening its own screen;
- the `asOf` date, when configured;
- a link to the document of each attributed statement, with the source's label.

The title, the statement's text, `sources` and `donations` are part of a topic
and of the API, and the app does not render them in the notice.

Everything it says is configuration. No text, figure, source or link is written
in code.

## Turning it on and off

A topic is served while its own `enabled` field is `true`, and only then:

| Where                              | Default |
| ---------------------------------- | ------- |
| the topic's field in its JSON file | `false` |

There is no environment variable or repository variable. A topic that is not
listed in `topics/index.ts`, or is listed with `"enabled": false`, answers
`{ "topics": [] }` on `GET /topic-context`, every stat endpoint answers 404, a
stat's feed does not exist, nothing is fetched for it and the app renders
nothing.

### Publishing a topic

1. Review the topic file (below) with whoever owns the content.
2. Put it at `packages/backend/src/services/topicContext/topics/<id>.json` with
   `"enabled": true`, import it in `topics/index.ts` and add it to the list
   passed to `parseTopicConfigs`. This is a normal reviewed pull request, so the
   text, figures, links and match words each have an author and a diff. A file
   anywhere else is never read by anything.
3. Merge and deploy. The topic is served from that deploy, and the scheduler
   leader starts asking for its live figures (below) as it starts.

### Turning a topic off

Set its `enabled` back to `false` in a pull request and deploy. The edge caches
answers for up to two minutes.

## A topic file

A topic is one JSON file, validated when the backend starts and by the tests
(`topicSchema.ts`). A file that does not validate fails the build, never a
reader.

```jsonc
{
  "id": "example-topic", // lower case words joined by - or _; part of the URL
  "enabled": false, // a topic is served only while this is true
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
- The app's static strings ("Context from Mention", "As of {date}", …) come from
  the app's catalogs (`topicContext.*` in `packages/frontend/locales`), in every
  supported language.

### Attributed statements

```jsonc
"statements": [
  {
    "text": { "en": "According to the Example Panel, …" },
    "attributedTo": { "en": "Example Panel" },      // must appear in the line, per language
    "source": {
      "label": { "en": "Example Panel report (2026)" },
      "url": "https://example.org/report.pdf",
      "date": "2026-01-02"
    },
    "metadata": {}                                   // e.g. the standard of proof; never served
  }
]
```

A claim somebody else makes is served as theirs, with a link to the document;
the notice shows the link alone, labelled with `source.label`. A line that does
not name who says it, in every language it is written in, or has no `https`
source link, label and date, fails validation. It takes the approved wording
only: the app adds nothing to it.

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

Each stat is one figure. The notice shows the first three in a row, as the
profile shows its counts: the number and its label, nothing else. Tapping it
opens a screen with the figure's attribution, the latest reports of its sources
and the posts of its source accounts.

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
- `x`: an X handle (`@example`). **X accounts are never fetched** for a stat's
  feed.

The API serves each account as its **Mention profile handle** (an X account as
`example@x.com`), and the screen links that profile. A configured `url`, the
account's own page, records it for review and is never served.

Only `mention` and `fediverse` accounts feed the stat's posts: the feed shows
**only posts those accounts published**, newest first, boosts excluded, the
usual safety filter applied, no ranking and no labelling. When a stat has no
readable account the screen shows its header, its reports and a "no posts
available yet" note with the links to the accounts' profiles.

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

Each entry is **the organisation's own donation page**. The API serves them; the
notice does not show them.

- **Mention handles no money.** There is no payment flow, no integration with any
  payment provider and no tracking of amounts or clicks beyond what the app's
  generic analytics already do.
- A stat is a figure from reviewed configuration. **A money stat must only show a
  total from reviewed configuration, never funds collected through Mention**,
  because Mention collects none. It is an ordinary stat with no special code.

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
  an enabled published topic states the series, so nothing is fetched while no
  topic does. It stores a snapshot only when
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
the values into `value`, `asOf` and `sourceUrl` or removes `proposed`. The
published figure never changes without that review.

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
topic: a short text, two attributed statements, six stats, eight sources
and three donation links supplied and verified by Legal. It is published and
`enabled: true`, so it is served by the deploy that carries it. It matches
searches, hashtag pages, trends and feeds that name Gaza, the Gaza Strip,
Palestine, the West Bank, Rafah, Israel, Netanyahu or the IDF (in Spanish or
English) or use #Gaza, #Palestina, #Palestine, #FreePalestine, #Israel,
#Genocide, #Genocidio, #Netanyahu or #IDF, and never a religious or ethnic term
on its own. "Genocide" and "genocidio" match only as those exact hashtags, never
as a bare word, so a search about another genocide does not show the card. See [its notes](./topic-context/README.md) for what it
contains and Legal's internal notes.
