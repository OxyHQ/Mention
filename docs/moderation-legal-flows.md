# Legal moderation flows in Mention

DSA art. 17 statements of reasons, DMCA § 512 notice-and-takedown and DSA art. 9/10 authority orders. The shared design
is the legal flows design document in OxyHQ/oxy (`docs/moderation`, PR #2697); this page is what Mention does with it. Principles (Nate and
Legal): no Oxy staff reviews cases; copyright takedowns that pass automated validation and authority orders are applied
at once and the author is told; appeals of copyright counter-notices and of Mention's own community decisions go to a
CrowdSource jury; authority orders are **not** jury-appealable (the notice tells the author to seek redress before the
issuing authority or a court).

## Who does what

| Trigger                                                  | Restriction in Mention                        | Statement written by                                                                                    | Contest                                                     |
| -------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| CrowdSource jury verdict (`restrict`, `label_sensitive`) | `posts.status='restricted'` / content warning | **Mention** (`services/moderation/legal/statementIssuer.ts`, delivered by `statementDeliveryWorker.ts`) | jury appeal, handled by Mention (`handler: application`)    |
| Valid DMCA notice naming a Mention post URL              | `restrict` directive (Oxy → Mention)          | Oxy, after Mention's ack names the author                                                               | counter-notice (Oxy `POST /content-claims/counter-notices`) |
| Oxy file blocked (`file.blocked`)                        | media withheld (`oxyFiles/fileEvents.ts`)     | Oxy (its claim flow)                                                                                    | counter-notice                                              |
| Authority order (art. 9)                                 | `restrict` / `geo_restrict` directive         | Oxy                                                                                                     | none: redress before the authority or a court               |

## Mention API (the appeal screen's contract)

All routes need the person's Oxy session. Base path as the other Mention routes (`/moderation/...`).

### `GET /moderation/statements/:id`

`:id` is the Oxy statement id (the deep link `https://mention.org/moderation/appeal/<id>`, `mention://moderation/appeal/<id>`). Its page is never indexed: the shell answers it `X-Robots-Tag: noindex` and `<meta name="robots" content="noindex,follow">` (`appRoutePolicy`: every app route without a page of its own is `noindex`), and no sitemap lists it (`__tests__/appRoutePolicy.test.ts`).
The statement is read from Oxy with the caller's session, so Oxy answers 404 for anyone but the subject.

```jsonc
{
  "statement": { /* Oxy StatementView: restrictionType, trigger, decisionBasis, detectionAutomated, decisionAutomated,
                     ground {kind, code, legal, terms}, facts, contentSummary, content, territorialScope, effectiveAt,
                     expiresAt, contest {kind, handler, url, deadlineAt}, redress[], notice, events[], reference, … */ },
  // What the screen may offer. Mention decides; the screen never re-derives it.
  "action": "appeal" | "counter_notice" | "redress_only" | "none",
  // A jury appeal Mention (or Oxy) has open or decided for this statement; null when none was filed.
  "appeal": null | {
    "status": "open" | "decided",
    "filedAt": "ISO",
    "decidedAt": "ISO" | null,
    "outcome": "upheld" | "overturned" | "inconclusive" | null
  },
  // `action === "counter_notice"` only.
  "counterNotice": null | {
    "claimReference": "OXY-XXXX-XXXX" | null,   // from contest.url's `reference` query
    "state": "available" | "filed" | "reinstated" | "suit_filed",
    "reinstateAt": "ISO" | null                  // scheduled return of the content, when Oxy says so
  }
}
```

`statement.contest.reference` is never sent to the client. `action` is `appeal` while `contest.kind === 'jury_appeal'`,
no appeal exists and `contest.deadlineAt` has not passed; `counter_notice` for `contest.kind === 'counter_notice'`;
`redress_only` for `authority_redress` (the screen shows `redress[]` with the authority and member state and **no form**);
`none` otherwise.

### `POST /moderation/appeals`

Body `{ "statementId": string, "reason": AppealReason, "statement"?: string (≤ 2000) }` (`reason` is required; for a case Oxy holds it is ignored), `AppealReason` one of
`context_missing`, `policy_misapplied`, `finding_incorrect`, `exception_applies`, `not_responsible`,
`procedural_error`. `201 { "appeal": { status, filedAt, decidedAt, outcome } }`. Errors answer `{ success: false, error: { code, message } }`:
`404 STATEMENT_NOT_FOUND`, `409 STATEMENT_NOT_APPEALABLE` (authority orders, counter-notice statements),
`409 STATEMENT_APPEAL_EXISTS`, `410 STATEMENT_APPEAL_CLOSED`, `400 VALIDATION_ERROR`, `502 APPEAL_UNAVAILABLE`
(the jury service could not be reached: nothing was filed, try again).

### `POST /moderation/counter-notices`

The § 512(g)(3) counter-notice, relayed with the person's session to Oxy `POST /content-claims/counter-notices`. Body is
Oxy's `contentClaimCounterNoticeSchema` (strict):
`{ reference, subscriber: { name, address, phone, email }, material: { description, location }, explanation,
statements: { perjury: true, jurisdiction: true, serviceOfProcess: true, disclosure: true }, signature }` (`fileIds` optional;
the screen sends none). `201 { id, reference, state, fileIds }`. A `400` from Oxy is relayed unchanged as Oxy's `{ error, code, fields }`
(not the envelope above) (`fields` keyed by the body path, e.g. `subscriber.phone`) so the screen can mark the field.

## Notifications

A statement Mention writes also becomes a Mention notification: `type: 'moderation'`, `entityType: 'statement'`,
`entityId: <Oxy statement id>`, actor `system`. The inbox row carries `moderation: { event, restrictionType,
contentSummary }` with `event` one of `restricted`, `decided_upheld`, `decided_overturned`, `decided_inconclusive`,
`lifted`; it opens `/moderation/appeal/<statementId>`.

## Report flow

`POST /reports` accepts the `copyright` category (stored for the record). Copyright is not a CrowdSource taxonomy code
and never goes to a jury: the report sheet sends the reporter to Oxy's DMCA form
(`https://oxy.so/transparency/legal/report-content/` with the post URL) and the backend sends nothing for a report that
names only `copyright`. Mention keeps `https://mention.org/p/<id>` stable: Oxy resolves it as the claim's target.
