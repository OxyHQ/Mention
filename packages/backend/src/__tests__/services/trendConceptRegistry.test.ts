import { describe, expect, it } from 'bun:test';
import { conceptLabels, resolveTrendConcept } from '../../services/trending/conceptRegistry';
import { resolveTrendScope } from '../../services/trending/trendItems';

describe('multilingual trend concept identity', () => {
  it('resolves reviewed spellings across languages to one identity', () => {
    expect(resolveTrendConcept('oil', ['en'])?.id).toBe('topic:petroleum');
    expect(resolveTrendConcept('Petróleo', ['es'])?.id).toBe('topic:petroleum');
    expect(resolveTrendConcept('Pétrole', ['fr'])?.id).toBe('topic:petroleum');
  });

  it('shares political identities across languages without guessing a person from a common surname', () => {
    expect(resolveTrendConcept('Zelenski', ['es'])?.id).toBe(
      resolveTrendConcept('Zelenskyy', ['en'])?.id,
    );
    expect(resolveTrendConcept('Zelenski', ['es'])?.topic).toBe('politics');
    expect(resolveTrendConcept('Pedro Sanchez', ['es'])?.id).toBe('entity:pedro-sanchez');
    expect(resolveTrendConcept('Sánchez', ['es'])).toBeUndefined();
    expect(resolveTrendConcept('Président Trump', ['fr'])?.id).toBe('entity:donald-trump');
  });

  it('does not guess an unregistered translation', () => {
    expect(resolveTrendConcept('aceite', ['es'])).toBeUndefined();
  });

  it('keeps unrelated entities separate', () => {
    expect(resolveTrendConcept('Fanta', ['es'])?.id).not.toBe(
      resolveTrendConcept('Casa Blanca', ['es'])?.id,
    );
  });

  it('serves a reviewed audience label without changing identity', () => {
    const concept = resolveTrendConcept('oil', ['en']);
    expect(concept).toBeDefined();
    if (!concept) return;
    expect(conceptLabels(concept)).toMatchObject({ en: 'Oil', es: 'Petróleo' });
  });
});

describe('trend audience scope', () => {
  it('keeps language and geography independent', () => {
    expect(resolveTrendScope(['es', 'en'], ['US', 'MX'])).toBe('global');
    expect(resolveTrendScope(['es', 'en'], [])).toBe('multilingual');
    expect(resolveTrendScope(['es'], ['MX'])).toBe('regional');
    expect(resolveTrendScope(['es'], [])).toBe('language');
    expect(resolveTrendScope([], [])).toBe('community');
  });
});

it('links the topic picker translation, keeps adjacent subjects distinct and identifies the parent', () => {
  const child = resolveTrendConcept('Astronomía', ['es-ES']);
  expect(child?.id).toBe('topic:astronomy');
  expect(child?.topic).toBe('science');
  expect(child?.id).toEqual(resolveTrendConcept('astronomy', ['en'])?.id);
  expect(resolveTrendConcept('telescope', ['en'])).toBeUndefined();
  expect(resolveTrendConcept('NYC', ['es'])?.id).not.toEqual(
    resolveTrendConcept('NYT', ['es'])?.id,
  );
  expect(resolveTrendConcept('OTAN', ['es'])?.id).toEqual(resolveTrendConcept('NATO', ['en'])?.id);
});

it('joins compact and unaccented topic labels without merging siblings or guessing a language', () => {
  expect(resolveTrendConcept('astronomia', ['es-ES'])?.id).toBe('topic:astronomy');
  expect(resolveTrendConcept('InteligenciaArtificial', ['es'])?.id).toBe('topic:ai');
  expect(resolveTrendConcept('ArtificialIntelligence', ['en'])?.id).toBe('topic:ai');
  expect(resolveTrendConcept('astronomia', ['en'])).toBeUndefined();
  expect(resolveTrendConcept('machine learning', ['en'])).toBeUndefined();
});
