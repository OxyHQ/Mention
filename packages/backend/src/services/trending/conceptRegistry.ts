/**
 * Deterministic multilingual concept identity for trending.
 *
 * Terms remain the words authors wrote; a concept is the language-independent
 * identity several terms may express.  This module deliberately contains no
 * inference or translation.  Every equivalence is reviewable source data and
 * an unknown term simply remains unresolved.
 */

import { POLITICAL_FIGURES } from '../moderation/contentClassification/taxonomy';
import { SUBTOPICS, topicLabelVariants } from '../moderation/contentClassification/topicHierarchy';
export type TrendConceptKind = 'topic' | 'entity' | 'organization' | 'place' | 'product';

export interface TrendConceptDefinition {
  id: string;
  kind: TrendConceptKind;
  labels: Readonly<Record<string, string>>;
  aliases: Readonly<Record<string, readonly string[]>>;
  topic?: string;
}

// Only the bilingual names are identities. Related terms (a telescope
// and astronomy, for example) are evidence of interest, never synonyms.
const DEFINITIONS: readonly TrendConceptDefinition[] = [
  ...SUBTOPICS.map(({ slug, en, es, parent }) => ({
    id: 'topic:' + slug,
    kind: 'topic' as const,
    labels: { en, es },
    aliases: { en: topicLabelVariants(en), es: topicLabelVariants(es) },
    topic: parent,
  })),
  {
    id: 'organization:european-union',
    kind: 'organization',
    labels: { en: 'European Union', es: 'Unión Europea' },
    aliases: { en: ['european union'], es: ['unión europea', 'union europea'] },
    topic: 'politics',
  },
  {
    id: 'organization:united-nations',
    kind: 'organization',
    labels: { en: 'United Nations', es: 'Naciones Unidas' },
    aliases: { en: ['united nations'], es: ['naciones unidas', 'onu'] },
    topic: 'politics',
  },
  {
    id: 'organization:nato',
    kind: 'organization',
    labels: { en: 'NATO', es: 'OTAN' },
    aliases: { en: ['nato'], es: ['otan'] },
    topic: 'politics',
  },
  {
    id: 'place:new-york-city',
    kind: 'place',
    labels: { en: 'New York City', es: 'Nueva York' },
    aliases: { und: ['nyc'], en: ['new york city'], es: ['nueva york'] },
  },
  {
    id: 'organization:new-york-times',
    kind: 'organization',
    labels: { und: 'The New York Times' },
    aliases: { und: ['nyt', 'new york times', 'the new york times'] },
    topic: 'journalism',
  },
  {
    id: 'topic:climate-change',
    kind: 'topic',
    labels: { en: 'Climate change', es: 'Cambio climático' },
    aliases: { en: ['climate change'], es: ['cambio climático', 'cambio climatico'] },
    topic: 'science',
  },

  ...POLITICAL_FIGURES.map(
    ({ id, name, aliases, localized }): TrendConceptDefinition => ({
      id: 'entity:' + id,
      kind: 'entity',
      labels: { en: name, es: name, fr: name, de: name },
      aliases: {
        und: [name.toLowerCase(), ...aliases],
        ...localized,
      },
      topic: 'politics',
    }),
  ),
  {
    id: 'place:white-house',
    kind: 'place',
    labels: { en: 'White House', es: 'Casa Blanca', fr: 'Maison-Blanche', de: 'Weißes Haus' },
    aliases: {
      en: ['white house'],
      es: ['casa blanca'],
      fr: ['maison blanche', 'maison-blanche'],
      de: ['weißes haus', 'weisses haus'],
    },
    topic: 'politics',
  },
  {
    id: 'topic:petroleum',
    kind: 'topic',
    labels: {
      en: 'Oil',
      es: 'Petróleo',
      fr: 'Pétrole',
      de: 'Erdöl',
      it: 'Petrolio',
      pt: 'Petróleo',
    },
    aliases: {
      en: ['oil', 'crude oil'],
      es: ['petróleo', 'petroleo', 'crudo'],
      fr: ['pétrole', 'petrole'],
      de: ['erdöl', 'erdoel'],
      it: ['petrolio'],
      pt: ['petróleo', 'petroleo'],
    },
    topic: 'business',
  },
  {
    id: 'product:fanta',
    kind: 'product',
    labels: { und: 'Fanta' },
    aliases: { und: ['fanta'] },
    topic: 'food',
  },
];

const normalize = (value: string): string =>
  value
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[ _-]+/g, ' ');

const aliasIndex = new Map<string, TrendConceptDefinition>();
for (const definition of DEFINITIONS) {
  for (const [language, aliases] of Object.entries(definition.aliases)) {
    for (const alias of aliases) aliasIndex.set(`${language}\u0000${normalize(alias)}`, definition);
  }
}

/** Resolve only an explicitly registered alias; no guessed translation. */
export function resolveTrendConcept(
  term: string,
  languages: readonly string[] = [],
): TrendConceptDefinition | undefined {
  const normalized = normalize(term);
  for (const language of languages) {
    const match = aliasIndex.get(`${language.toLowerCase().split('-')[0]}\u0000${normalized}`);
    if (match) return match;
  }
  return aliasIndex.get(`und\u0000${normalized}`);
}

/** Labels safe to persist on a trend row. */
export function conceptLabels(concept: TrendConceptDefinition | undefined): Record<string, string> {
  return concept ? { ...concept.labels } : {};
}
