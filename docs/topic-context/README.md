# The Palestine topic

`packages/backend/src/services/topicContext/topics/palestine.json` is the first
topic context notice. It is published (listed in `topics/index.ts`) and has
`"enabled": true`, so the deploy that carries it serves it; there is no master
switch. Tests check that it validates, what it matches and what it never does,
that nothing it serves carries a committed casualty number, and that its bridges
stay disabled.

Content was prepared and verified by Legal (Legalus, 2 Dec 2026) and approved
by Nate (Comisión Palestina, 3 Dec 2026). On 3 Dec 2026 Nate asked for a compact
notice: the long paragraph was replaced by a short text, and the notice shows
only that text, the first three stats and the links to the two documents
(see [what a notice shows](../topic-context.md#topic-context-notices)). The eight
sources are the "Enlaces bajo el recuadro" with their labels, and the six stats
are `stats.json`'s tiles in its order. Fields the schema does not model are kept
in each `metadata` for audit.

## What is in it

- **Text**: `content.es.body` and `content.en.body`, two sentences on the UN
  Commission of Inquiry's conclusion and the ICC arrest warrant, drafted by
  Legalus and approved word for word by Nate (3 Dec 2026). There is no `title`
  and no placeholder, so the notice states no source or date for the live
  figures; each stat's screen does.
- **Attributed line** (`statements`), Legalus-approved (3 Dec 2026): the UN
  Independent International Commission of Inquiry's finding of September 2025,
  worded as its own, with its report `A/HRC/60/CRP.3` of 16 Sept 2025 as the
  link. The notice shows only that link, labelled «Informe de la ONU (sept.
  2025)» / "UN report (Sept. 2025)".
  The Commission's standard of proof is **reasonable grounds** ("The Commission
  concludes on reasonable grounds…"); the notice does not state it, so the
  standard is recorded here and in the line's `metadata`, with the press release
  and the UN mirror. This wording supersedes the phrasing suggested in the
  internal note below.
- **Second attributed line**: the International Criminal Court's arrest warrant,
  the body's second sentence verbatim, linked to the ICC press release of 21 Nov
  2024 and labelled «Orden de la CPI (nov. 2024)» / "ICC order (Nov. 2024)".
- **Sources**: eight links, served and not shown, https only (Israel's position
  was `http://` in Legal's file). Legal supplied the labels in Spanish only, so
  both languages carry them as written.
- **Stats**: `killed`, `children`, `injured` are **live**: value, source, link and
  date come from the latest snapshot (the OCHA seed, then the Tech for Palestine
  API), and their headers are Legal's wording with placeholders. `displaced`,
  `food_insecurity` and `child_malnutrition` are **fixed** OCHA and IPC figures,
  exactly as Legal supplied them. The children header dropped the hard-coded count
  of identified deaths and the "published" date, because they were casualty
  numbers and dates written into text; the label and the rest are Legal's.
- **Source accounts**: Legal verified official accounts **on X only**; no official
  fediverse account is verified. A stat's feed does not read X accounts, so each
  stat's screen shows its header, its reports and links to those accounts'
  Mention profiles (`name@x.com`), with a "no posts available yet" note. No X
  scraper or integration is built.
- **bird.makeup replicas** are unofficial and **rejected**: they are kept only as
  disabled metadata (`metadata.fediverseBridges`), never fetched or shown.
- **Reports** (official ReliefWeb RSS feeds): OCHA (`S1503`) for `killed`,
  `injured`, `displaced`; OCHA and UNICEF (`S1979`) for `children`; IPC (`S3495`,
  ReliefWeb organisation `ipc-0`) and WFP (`S1741`) for `food_insecurity` and
  `child_malnutrition`. All use country `PC180`.
- **Donations** (served, not shown), the three approved organisations, each with
  its own page: Médicos Sin Fronteras (MSF España), Oxfam Intermón (the Gaza
  emergency page, not the transparency page) and Acción contra el Hambre. No
  UNICEF or UNRWA links. The button labels ("Donar a …", "Donate to …") were
  written from the organisation names and need Legal's confirmation.
- **Match words**, approved by Nate and Legalus on 3 Dec 2026; Netanyahu, IDF
  and the hashtags #Genocide/#Genocidio added at Nate's request. Terms: Gaza,
  Franja de Gaza, Palestina, Cisjordania, Rafah, Israel, Netanyahu, IDF
  (Spanish); Gaza, Gaza Strip, Palestine, West Bank, Rafah, Israel, Netanyahu, IDF
  (English). Hashtags: #Gaza, #Palestina, #Palestine, #FreePalestine, #Israel,
  #Genocide, #Genocidio, #Netanyahu, #IDF. "Genocide"/"genocidio" are hashtags
  only, never terms: a search for another genocide (Rwanda, Armenia) must not
  show this card. Israel is listed as a country;
  religious and ethnic terms (judío, judía, Jewish, Jew and the like) are never
  listed and never match, and a test holds that. Matching is whole-term and case-
  and accent-insensitive, so `israelí`, `Israeli` and `Palestinian` do not match.
  No topic-level `asOf` is set: the text carries its own dates.

## Turning it off

Set `"enabled": false` in `palestine.json` in a pull request and deploy. See
[Topic context notices](../topic-context.md).

## Legal's internal notes (not shown to readers)

Verbatim from `context-box.md` ("Decisiones de redacción"); they are not part of
the notice.

- **«Dictador» no está.** No se halló ninguna cita verificable que llame «dictador» a Netanyahu (ver `sources.md`, final). «Asesino» sí, atribuido a Gabriel Rufián (C2).
- **Genocidio/crímenes:** solo como atribución. Sánchez usa «genocidio» (C1); la CIJ **no** ha concluido genocidio (solo medidas provisionales y «derechos plausibles», B1–B4); la Comisión de la ONU sí lo concluyó (B6) pero no habla en nombre de la ONU: si se menciona, ponerlo como «según una comisión de investigadores independientes designada por el Consejo de Derechos Humanos». Por límite de palabras no entra en el texto corto; puede ir en la pantalla de la ficha.
- **CPI:** «presuntos crímenes»; la Sala halló «motivos razonables para creer» (B5). Nadie ha sido juzgado ni condenado.
- **Equidad:** frase de rechazo de Israel (C4/C5). Los 1.200 israelíes muertos el 7-oct y los rehenes no caben en 120 palabras; OCHA los recoge en el mismo snapshot («Over 1,200 reported fatalities», fuente: medios israelíes citando fuentes oficiales). Recomiendo añadir una línea «Hamás atacó Israel el 7 oct 2023; OCHA cita más de 1.200 muertos israelíes (a 18 nov 2026)» si Nate quiere reforzar la neutralidad.
- **Hambruna:** la IPC **ya no** clasifica hambruna (jul 2026); el texto lo dice en pasado y con fecha. No escribir «niños pasando hambre» como hecho actual sin cifra IPC/UNICEF con fecha.
- **Cifras de Gaza:** siempre «según el Ministerio de Sanidad de Gaza, citado por OCHA»; OCHA aclara que lo gestionan autoridades de facto y no está verificado por la ONU.

Notes on the tiles, also from Legal:

1. «Personas en fase 5/hambruna» se ha sustituido por «fase 3 o peor»: a fecha de hoy el IPC no clasifica a nadie en fase 5 (toda la Franja está en fase 3). Poner «hambruna» como cifra actual sería falso.
2. Desplazados: hay dos cifras verificadas que miden cosas distintas: 1,43 M en tiendas (OCHA, 16 nov 2026) y ~1,7 M desplazados (UNICEF citando a OCHA, 30 jun 2026). Se usa la más reciente y primaria; la otra queda en `note`.
3. Como la ficha solo muestra número + etiqueta, la etiqueta incluye «reportados» / «previstos» y la cifra de Sanidad de Gaza nunca debe aparecer sin la cabecera de atribución al tocarla. La pantalla de destino debe abrirse con la cabecera completa (`header_text_*`) antes del feed.
4. Feed: cuentas oficiales verificadas en X: @ochaopt, @UNICEFpalestine, @unicef, @WFP y @theIPCinfo (confianza media: figura en el LinkedIn del IPC). No se ha verificado ninguna cuenta oficial en el fediverso/Mastodon. `bird.makeup` ofrece réplicas no oficiales: solo con aprobación de Nate y rotuladas como réplica (Legal later rejected them).
5. Actualización: solo desde la fuente primaria y con fecha; si una cifra no puede verificarse, se quita la ficha.
