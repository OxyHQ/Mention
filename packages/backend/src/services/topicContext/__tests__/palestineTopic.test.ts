import { describe, expect, it } from 'bun:test';
import { createTopicContext } from '../topicContext';
import { publishedTopics } from '../topics';
import type { TopicConfig } from '../topicSchema';
import { exampleSnapshot, snapshotsOf } from '../../../__tests__/helpers/topicContextFixtures';

const palestine = publishedTopics.find((topic) => topic.id === 'palestine') as TopicConfig;

/** The figures Legal's file carried; none may be written into anything served. */
const COMMITTED_FIGURES = [
  '74710',
  '74.710',
  '74,710',
  '176131',
  '176.131',
  '176,131',
  '21976',
  '21.976',
  '21,976',
];

/** The topic as published, with a search term so it can be matched. */
const searchable = {
  ...palestine,
  match: { ...palestine.match, terms: { en: ['example-term'] } },
};

const api = {
  ...exampleSnapshot,
  source: 'tech-for-palestine',
  killed: 80001,
  children: 30002,
  injured: 190003,
  lastUpdate: '2026-12-02',
  childrenLastUpdate: '2026-12-02',
};
const seed = {
  ...exampleSnapshot,
  source: 'ocha',
  killed: 74710,
  children: 21976,
  injured: 176131,
  lastUpdate: '2026-11-18',
  childrenLastUpdate: '2026-10-07',
};

const served = (snapshot: typeof api) =>
  createTopicContext({
    topics: [searchable],
    snapshots: snapshotsOf(snapshot),
  });

async function everythingServed(snapshot: typeof api, locale: string) {
  const context = served(snapshot);
  const topics = await context.match({ surface: 'search', query: 'example-term', locale });
  const details = await Promise.all(
    palestine.stats.map((stat) => context.statDetail('palestine', stat.id, locale)),
  );
  return { topics, details, text: JSON.stringify({ topics, details }) };
}

describe('the published Palestine topic', () => {
  it('is published and on', () => {
    expect(palestine.enabled).toBe(true);
  });

  it('matches the places it is about, in either language, and its hashtags', async () => {
    const context = createTopicContext({ topics: [palestine], snapshots: snapshotsOf(api) });
    for (const query of [
      'Gaza',
      'noticias de la Franja de Gaza',
      'GAZA STRIP',
      'Palestina',
      'palestine',
      'Cisjordania',
      'West Bank',
      'Rafah',
      'Israel',
      'noticias sobre ISRAEL hoy',
    ]) {
      expect(await context.match({ surface: 'search', query })).toHaveLength(1);
    }
    for (const hashtag of ['Gaza', '#Palestina', '#Palestine', '#FreePalestine', '#Israel']) {
      expect(await context.match({ surface: 'hashtag', hashtag })).toHaveLength(1);
    }
    for (const query of ['ver #FreePalestine', 'ver #israel']) {
      expect(await context.match({ surface: 'search', query })).toHaveLength(1);
    }
  });

  it('matches Netanyahu and the IDF as terms and hashtags, in either language', async () => {
    const context = createTopicContext({ topics: [palestine], snapshots: snapshotsOf(api) });
    for (const term of ['Netanyahu', 'IDF']) {
      for (const query of [term, term.toUpperCase(), term.toLowerCase(), `#${term}`]) {
        expect(await context.match({ surface: 'search', query })).toHaveLength(1);
        expect(await context.match({ surface: 'trend', query })).toHaveLength(1);
        expect(await context.match({ surface: 'hashtag', hashtag: query })).toHaveLength(1);
      }
    }
    for (const query of ['news about the idf today', 'ver #Netanyahu']) {
      expect(await context.match({ surface: 'search', query })).toHaveLength(1);
    }
    for (const locale of ['es', 'en']) {
      const [topic] = await context.match({ surface: 'search', query: 'IDF', locale });
      expect(topic?.id).toBe('palestine');
    }
  });

  it('matches genocide only as the exact hashtags #Genocide and #Genocidio, never as a bare word', async () => {
    const context = createTopicContext({ topics: [palestine], snapshots: snapshotsOf(api) });
    for (const tag of ['Genocide', 'Genocidio']) {
      for (const hashtag of [tag, `#${tag}`, `#${tag.toUpperCase()}`]) {
        expect(await context.match({ surface: 'hashtag', hashtag })).toHaveLength(1);
      }
      for (const query of [`#${tag}`, `ver #${tag.toLowerCase()} hoy`]) {
        expect(await context.match({ surface: 'search', query })).toHaveLength(1);
        expect(await context.match({ surface: 'trend', query })).toHaveLength(1);
      }
    }
    for (const query of [
      'genocide',
      'Genocidio',
      'genocide in Rwanda',
      'the Armenian genocide',
      'genocidio armenio',
      'el genocidio de Ruanda',
    ]) {
      expect(await context.match({ surface: 'search', query })).toEqual([]);
      expect(await context.match({ surface: 'trend', query })).toEqual([]);
    }
    // A Gaza-specific word still brings the card, whatever else the query says.
    expect(await context.match({ surface: 'search', query: 'genocide in Gaza' })).toHaveLength(1);
  });

  it('matches whole terms only, so a term inside another word does not match', async () => {
    const context = createTopicContext({ topics: [palestine], snapshots: snapshotsOf(api) });
    for (const query of ['midfield', 'idfa', 'netanyahus', 'pre-idfx']) {
      expect(await context.match({ surface: 'search', query })).toEqual([]);
    }
    for (const hashtag of ['midfield', 'IDFA', 'Genocides', '#Genocidal', '#Netanyahus']) {
      expect(await context.match({ surface: 'hashtag', hashtag })).toEqual([]);
    }
  });

  it('never matches a religious or ethnic term, or an identity, on its own', async () => {
    const context = createTopicContext({ topics: [palestine], snapshots: snapshotsOf(api) });
    for (const query of [
      'judío',
      'judio',
      'judía',
      'judíos',
      'judías',
      'Jewish',
      'Jew',
      'Jews',
      'hebreo',
      'Hebrew',
      'sionista',
      'Zionist',
      'árabe',
      'Arab',
      'musulmán',
      'Muslim',
      'cristiano',
      'Christian',
      'israelí',
      'Israeli',
      'Palestinian',
      'Hamas',
      'noticias de hoy',
    ]) {
      expect(await context.match({ surface: 'search', query })).toEqual([]);
    }
    for (const hashtag of ['Jewish', 'Jew', 'judio', 'Muslim', 'Israeli', 'IsraelGaza', 'Gazas']) {
      expect(await context.match({ surface: 'hashtag', hashtag })).toEqual([]);
    }
  });

  it('lists no religious or ethnic term among its terms or hashtags', () => {
    const identity =
      /jud[ií]|jew|hebr|s[ií]onis|zionis|[aá]rab|musulm|muslim|islam|crist|christ|catol|cathol|hind[uú]|budis|buddh|ateo|atheis/i;
    const listed = [...Object.values(palestine.match.terms).flat(), ...palestine.match.hashtags];
    expect(listed).toContain('Israel');
    for (const entry of listed) expect(entry).not.toMatch(identity);
  });

  it('states the approved text, word for word', async () => {
    for (const [locale, body] of [
      [
        'es',
        'La Comisión de Investigación de la ONU concluyó en septiembre de 2025 que Israel está cometiendo genocidio contra el pueblo palestino en Gaza, y que Benjamín Netanyahu, Isaac Herzog y Yoav Gallant incitaron a cometerlo. La Corte Penal Internacional ha dictado una orden de arresto contra Netanyahu por crímenes de guerra y de lesa humanidad, entre ellos el asesinato y el uso del hambre como arma.',
      ],
      [
        'en',
        'In September 2025, the UN Commission of Inquiry concluded that Israel is committing genocide against the Palestinian people in Gaza, and that Benjamin Netanyahu, Isaac Herzog and Yoav Gallant incited it. The International Criminal Court has issued an arrest warrant for Netanyahu for war crimes and crimes against humanity, including murder and the use of starvation as a weapon.',
      ],
    ] as const) {
      const { topics } = await everythingServed(api, locale);
      expect(topics[0]?.body).toBe(body);
    }
  });

  it('states the live figures of the latest snapshot, in both languages', async () => {
    const english = await everythingServed(api, 'en');
    expect(english.details.map((detail) => detail?.value).slice(0, 3)).toEqual([
      '80,001',
      '30,002',
      '190,003',
    ]);
    const spanish = await everythingServed(api, 'es');
    expect(spanish.details[0]?.value).toBe('80.001');
    expect(spanish.text).toContain('2 dic 2026');
  });

  it('gives the killed tile the source and date of the snapshot it states', async () => {
    for (const [snapshot, source, date] of [
      [api, 'Tech for Palestine', '2 Dec 2026'],
      [seed, 'OCHA', '18 Nov 2026'],
    ] as const) {
      const { details } = await everythingServed(snapshot, 'en');
      const figure = snapshot.killed.toLocaleString('en');
      const killed = details[0];
      expect(killed?.value).toBe(figure);
      expect(killed?.headerText).toContain(figure);
      expect(killed?.headerText).toContain(`as of ${date}`);
      expect(killed?.sourceName).toContain(source);
    }
  });

  it('credits the API by name once it has answered, and OCHA while the seed is the latest', async () => {
    const live = await everythingServed(api, 'en');
    expect(live.details[0]?.sourceName).toBe('Gaza Ministry of Health, via Tech for Palestine');
    expect(live.details[0]?.sourceUrl).toBe(
      'https://data.techforpalestine.org/api/v3/summary.json',
    );
    const fromSeed = await everythingServed(seed, 'es');
    expect(fromSeed.details[0]?.sourceName).toBe('Ministerio de Sanidad de Gaza, vía OCHA');
    expect(fromSeed.details[0]?.headerText).toContain('a 18 nov 2026');
    expect(fromSeed.details[1]?.headerText).toContain('desglose a 7 oct 2026');
  });

  it('writes no committed casualty number into anything served while the snapshot differs', async () => {
    for (const locale of ['en', 'es']) {
      const { text } = await everythingServed(api, locale);
      for (const figure of COMMITTED_FIGURES) expect(text).not.toContain(figure);
    }
  });

  it('keeps the figures of other sources as committed, fixed stats', async () => {
    const { details } = await everythingServed(api, 'en');
    expect(details.slice(3).map((detail) => detail?.id)).toEqual([
      'displaced',
      'food_insecurity',
      'child_malnutrition',
    ]);
    for (const stat of palestine.stats.slice(3)) {
      expect(stat.figure).toBeUndefined();
      expect(stat.value).toBeDefined();
    }
  });

  it('serves the eight sources and the three approved donation links, https only', async () => {
    const { topics } = await everythingServed(api, 'en');
    expect(topics[0]?.sources).toHaveLength(8);
    expect(topics[0]?.donations.map((donation) => donation.ngoName)).toEqual([
      'Médicos Sin Fronteras (MSF España)',
      'Oxfam Intermón',
      'Acción contra el Hambre',
    ]);
    const urls = [...(topics[0]?.sources ?? []), ...(topics[0]?.donations ?? [])].map(
      (link) => link.url,
    );
    expect(urls.every((url) => url.startsWith('https://'))).toBe(true);
  });

  it('serves each attributed line only together with who says it and the source link', async () => {
    const report =
      'https://www.ohchr.org/sites/default/files/documents/hrbodies/hrcouncil/sessions-regular/session60/advance-version/a-hrc-60-crp-3.pdf';
    const warrant =
      'https://www.icc-cpi.int/news/situation-state-palestine-icc-pre-trial-chamber-i-rejects-state-israels-challenges';
    for (const [locale, commission, court] of [
      [
        'es',
        [
          'Comisión Internacional Independiente de Investigación de la ONU',
          'Informe de la ONU (sept. 2025)',
        ],
        ['Corte Penal Internacional', 'Orden de la CPI (nov. 2024)'],
      ],
      [
        'en',
        ['UN Independent International Commission of Inquiry', 'UN report (Sept. 2025)'],
        ['International Criminal Court', 'ICC order (Nov. 2024)'],
      ],
    ] as const) {
      const { topics } = await everythingServed(api, locale);
      const statements = topics[0]?.statements ?? [];
      expect(statements.map(({ source }) => source)).toEqual([
        { label: commission[1], url: report },
        { label: court[1], url: warrant },
      ]);
      expect(statements[0]?.text).toContain(commission[0]);
      expect(statements[1]?.text).toContain(court[0]);
    }
    expect(palestine.statements.map(({ source }) => source.date)).toEqual([
      '2025-09-16',
      '2024-11-21',
    ]);
  });

  it('serves every source account as its Mention profile, never an external page', async () => {
    const { details } = await everythingServed(api, 'es');
    const accounts = details.flatMap((detail) => detail?.sourceAccounts ?? []);
    expect(accounts.map((account) => account.handle)).toContain('ochaopt@x.com');
    for (const account of accounts) {
      expect(account.handle).toMatch(/^\w+@x\.com$/);
      expect(Object.keys(account)).toEqual(['platform', 'handle']);
    }
  });

  it('keeps the unofficial bridges disabled and out of every fetchable field', () => {
    for (const stat of palestine.stats) {
      expect(stat.sourceAccounts.every((account) => account.platform === 'x')).toBe(true);
      expect(JSON.stringify(stat.sourceAccounts)).not.toContain('bird.makeup');
      expect(stat.metadata?.fediverseBridges).toMatchObject({ enabled: false });
    }
  });
});
