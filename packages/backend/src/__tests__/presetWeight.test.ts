import { mixKey } from '../mtn/feed/recommendation/windowMix';
import { varietyUnitOf } from '../mtn/feed/recommendation/policy';
import { expect, it } from 'vitest';
import {
  acceptsVisibleStory,
  presetWeight,
  readerInterests,
  timelineSubjects,
} from '../mtn/feed/recommendation/interests';
import { varietyTopic } from '../services/moderation/contentClassification/topicHierarchy';
import type { CandidatePost, FeedEngineContext } from '../mtn/feed/engine/types';

const now = Date.now();
const ctx = { rankingAsOf: now, followingIdSet: new Set(['friend']) } as FeedEngineContext;
function post(hours: number, likes: number, oxyUserId = 'new') {
  return {
    oxyUserId,
    createdAt: new Date(now - hours * 3600000),
    stats: { likesCount: likes },
  } as CandidatePost;
}

it('prefers fresh public home posts, rising trends and less exposed discovery authors', () => {
  const home = presetWeight('for_you', ctx);
  const trends = presetWeight('trending', ctx);
  const discover = presetWeight('explore', ctx);
  const fresh = post(0, 0);
  const rising = post(2, 100);
  expect(home(fresh)).toBeGreaterThan(home(rising));
  expect(trends(rising)).toBeGreaterThan(trends(fresh));
  expect(trends(rising)).toBeGreaterThan(trends(post(50, 100)));
  expect(discover(fresh)).toBeGreaterThan(discover(rising));
  expect(discover(rising)).toBeGreaterThan(discover(post(2, 100, 'friend')));
  expect(presetWeight('following', ctx)(rising)).toBe(1);
  expect(
    presetWeight('for_you', {
      ...ctx,
      currentUserId: 'reader',
      interestTags: ['friends-and-family'],
      followingIds: ['friend'],
    })(post(0, 2, 'friend')),
  ).toBe(1.5);
});

it('groups subtopics under their subject even when news is listed first', () => {
  expect(varietyTopic(['news', 'foreign_policy'])).toBe('politics');
  expect(varietyTopic(['Parliament'])).toBe('politics');
  expect(varietyTopic(['news'])).toBe('news');
  expect(varietyTopic([])).toBeUndefined();
});

const reader = {
  ...ctx,
  currentUserId: 'reader',
  followingIds: ['friend'],
  interestTags: ['news', 'science', 'sports', 'music'],
};
it('ignores learned political affinity but respects explicit relationships, topic children and feed scope', () => {
  const politics = { ...post(0, 5), _recommendationText: 'El debate electoral de esta noche' };
  const profile = {
    ...reader,
    userBehavior: { preferredAuthors: [{ authorId: 'new', weight: 100 }] },
  } as FeedEngineContext;
  const policy = readerInterests('for_you', profile);
  expect(policy?.excludes(politics)).toBe(true);
  expect(policy?.excludes({ ...politics, oxyUserId: 'friend' })).toBe(false);
  for (const tag of ['#Política', 'politics', 'elecciones', 'foreign_policy', 'parliament']) {
    expect(readerInterests('for_you', { ...reader, interestTags: [tag] })?.excludes(politics)).toBe(
      false,
    );
  }
  for (const tab of ['following', 'trending', 'custom'])
    expect(readerInterests(tab, reader)).toBeUndefined();
  expect(readerInterests('for_you', { ...reader, interestTags: [] })).toBeUndefined();
  expect(readerInterests('for_you', { ...reader, socialGraphUnavailable: true })).toBeUndefined();
  expect(
    readerInterests('for_you', { ...reader, interestTags: ['friends-and-family'] }),
  ).toBeUndefined();
});
it('checks every topic and registry reference, without confusing a match or a privacy policy with politics', () => {
  const policy = readerInterests('explore', reader);
  for (const meta of [
    { topics: ['news', 'politics'] },
    { topicRefs: [{ name: 'foreign_policy' }] },
    { hashtagsNorm: ['politica'] },
  ]) {
    expect(policy?.excludes({ ...post(0, 5), postClassification: meta } as CandidatePost)).toBe(
      true,
    );
  }
  for (const text of [
    'La política de privacidad del club',
    'Un partido de fútbol',
    'Nueva música para una fiesta',
  ]) {
    expect(policy?.excludes({ ...post(0, 1), _recommendationText: text })).toBe(false);
  }
});

it('screens political asides in science recommendations without treating a timescale analogy as biology', () => {
  const text =
    'El sistema solar y el año galáctico. Toda la existencia de Homo sapiens duraría dos minutos.';
  const article = { ...post(0, 5), _recommendationText: text };
  expect(timelineSubjects(article)).toEqual(['science', 'astronomy']);
  expect(
    timelineSubjects({ ...article, _recommendationText: 'La evolución del Homo sapiens' }),
  ).toContain('biology');
  for (const feed of ['for_you', 'explore', 'videos', 'media']) {
    const policy = readerInterests(feed, reader);
    expect(policy?.excludes(article)).toBe(false);
    for (const aside of [
      'Y ahí está el Feijóo.',
      'Feijoo responde',
      'Isabel Díaz Ayuso',
      'El sondeo electoral',
    ]) {
      const mixed = { ...post(0, 5), _recommendationText: text + '\n' + aside };
      expect(policy?.excludes(mixed)).toBe(true);
      expect(policy?.excludes({ ...mixed, oxyUserId: 'friend' })).toBe(false);
    }
  }
});

it('respects negative feedback and samples distinct subject families before repeats', () => {
  const policy = readerInterests('for_you', {
    ...reader,
    interestTags: ['science', 'astronomy', 'music', 'sports'],
  });
  const candidates = [
    'Una terraza al sol',
    'El nuevo telescopio',
    'Investigación científica',
    'Mi canción de música',
    'Un partido de fútbol',
    'Un partido de tenis',
  ].map((text) => ({ ...post(0, 0), _recommendationText: text }));
  candidates[4]._qualityWeight = 0.5;
  const order = policy?.arrange(candidates, 9, {
    weight: (p) => (p === candidates[3] ? 0.5 : 1),
    excludes: () => false,
  });
  expect(order?.map((p) => candidates.indexOf(p))).toEqual([1, 5, 0, 2, 3, 4]);
  expect(
    policy?.excludes({ ...post(0, 0), _recommendationText: 'Las últimas novedades #Política' }),
  ).toBe(true);
  expect(
    policy?.excludes({
      ...post(0, 0),
      _recommendationText: 'Resumen https://example.org/#politica',
    }),
  ).toBe(false);
});

it('considers the headline and recognized concepts on personalized video and media discovery', () => {
  for (const tab of ['videos', 'media']) {
    const policy = readerInterests(tab, reader);
    expect(
      policy?.excludes({ ...post(0, 2), content: { title: 'Debate electoral en el Senado' } }),
    ).toBe(true);
    expect(
      policy?.excludes({
        ...post(0, 2),
        postClassification: { trendTerms: ['casa blanca'], languages: ['es'] },
      } as CandidatePost),
    ).toBe(true);
  }
  expect(
    readerInterests('videos', { ...reader, videoFilters: { relatedTo: 'watch' } }),
  ).toBeUndefined();
});

it('uses the body on anonymous pages and separates electoral appeals from sporting matches', () => {
  const policy = readerInterests('for_you', reader);
  for (const body of [
    'Este domingo vota al partido de tu ciudad',
    'Comparecencia de la junta electoral',
    'Rueda de prensa de Javier Milei',
    'Debate sobre el proyecto de ley',
    'Intervención ante la junta electoral central',
    'La política penitenciaria española',
    'El periodismo debe ser antifascista',
    'Cuenta atrás para el recuento de votos',
    'Election results and transfer of power',
    'Las negociaciones de paz y el alto el fuego',
    'Reunión del Consejo de Seguridad de la ONU',
    'Fue una figura política de gran altura',
    'El legado de un gran demócrata y servidor público',
  ]) {
    const item = { ...post(0, 0), _recommendationText: body };
    expect(varietyUnitOf([item], item, () => false).topic).toBe('politics');
    expect(policy?.excludes(item)).toBe(true);
  }
  for (const body of [
    'Gol en el descuento en LaLiga',
    'Esta noche Euroliga',
    'Duelo de tenistas en Roland Garros',
    'La selección de Israel juega un partido de fútbol',
  ]) {
    const item = { ...post(0, 0), _recommendationText: body };
    expect(varietyUnitOf([item], item, () => false).topic).toBe('sports');
    expect(policy?.excludes(item)).toBe(false);
  }
  expect(
    policy?.excludes({
      ...post(0, 0),
      _recommendationText: 'El partido se suspendió. Vota tu canción favorita.',
    }),
  ).toBe(false);
});

it('uses the same subject for page spacing and quotas on unlabelled and mixed imports', () => {
  const item = {
    ...post(0, 3),
    _recommendationText: 'La política fiscal y el recuento de votos',
    postClassification: { topics: ['tech', 'news'] },
  } as CandidatePost;
  expect(mixKey(item, false).topic).toBe('politics');
  expect(varietyUnitOf([item], item, () => false).topic).toBe('politics');
  expect(mixKey(item, true).topic).toBe('tech');
});

it('recognizes institutional politics in mixed news while preserving explicit choices', () => {
  const policy = readerInterests('for_you', {
    ...ctx,
    currentUserId: 'viewer',
    followingIds: ['friend'],
    interestTags: ['science', 'news'],
  });
  for (const body of [
    'El pleno municipal se reúne el viernes',
    'Nuevo pacto de legislatura',
    'The city council will vote on the proposal',
    'A congressional hearing on technology',
    'Trump anuncia su visita a Madrid',
    'El presidente Sánchez comparece esta tarde',
    'Zelenski anuncia un nuevo acuerdo',
    'The President of the United States spoke today',
    'New war authorization proposed this morning',
    'Pelosi responds to the statement',
    'El nuevo discurso de Joe Biden',
    'Una decisión sobre su futuro político',
    'Cambios en el sistema de partidos español',
    'La portavoz de Vox responde',
    'Una entrevista al ex congresista',
    'A former congresswoman looks back',
    'He cannot run for office this year',
    'Who is running for public office?',
    'La doctrina Dahiya y sus consecuencias',
    'The debate over the woke mind virus',
    'La noticia del día #PedroSanchez',
    'Updates #Zelenskyy',
  ]) {
    const item = {
      ...post(0, 1),
      _recommendationText: body,
      postClassification: { topics: ['news'] },
    } as CandidatePost;
    expect(policy?.excludes(item)).toBe(true);
    expect(policy?.excludes({ ...item, oxyUserId: 'friend' })).toBe(false);
  }
  expect(
    policy?.excludes({
      ...post(0, 2),
      _recommendationText: 'El partido se juega en el campo municipal',
    }),
  ).toBe(false);
});

it('links language-specific election, legislative and foreign policy phrases to politics', () => {
  for (const [body, topic] of [
    ['La candidata a la alcaldía', 'elections'],
    ['He ran for office last year', 'elections'],
    ['Los congresistas comparecen esta tarde', 'parliament'],
    ['A member of parliament', 'parliament'],
    ['El bloqueo económico de la isla', 'foreign-policy'],
    ['Hunger is rising under U.S. sanctions', 'foreign-policy'],
    ['Encuesta a votantes indecisos', 'elections'],
    ['Un análisis de la doctrina Dahiya', 'foreign-policy'],
  ]) {
    const subjects = timelineSubjects({ ...post(0, 1), _recommendationText: body });
    expect(subjects, body).toEqual(expect.arrayContaining(['politics', topic]));
  }
});

it('keeps ambiguous surnames, links, card games and verbs out of political coverage', () => {
  for (const body of [
    'Un gol de Sánchez en el descuento',
    'Un amplificador Vox para guitarra',
    'El calendario de partidos de fútbol',
    'Cambios en la política de privacidad',
    'Running to the office before work',
    'The mind of a marathon runner',
    'Harris won the tennis match',
    'My trump card was the ace of spades',
    'Quality should trump quantity',
    'Other stories https://example.com/trump',
    'Practicing the trumpet after class',
  ]) {
    expect(mixKey({ ...post(0, 1), _recommendationText: body }, false).topic, body).not.toBe(
      'politics',
    );
  }
});

it('checks the actual quoted story and single link title after access checks', () => {
  const ctx = { ...reader, readerInterests: readerInterests('for_you', reader) };
  const originalPost = {
    id: 'quoted',
    content: { text: 'El pleno municipal de hoy' },
  } as NonNullable<Parameters<typeof acceptsVisibleStory>[0]['originalPost']>;
  const post = {
    id: 'quote',
    content: { text: 'Increíble' },
    quotedPost: originalPost,
  } as Parameters<typeof acceptsVisibleStory>[0];
  expect(acceptsVisibleStory(post, ctx)).toBe(false);
  expect(acceptsVisibleStory({ ...post, quotedPost: null }, ctx)).toBe(true);
  expect(acceptsVisibleStory({ ...post, quotedPost: null, originalPost }, ctx)).toBe(false);
  expect(
    acceptsVisibleStory(
      { documents: [{ title: 'La campaña electoral de este año' }] } as Parameters<
        typeof acceptsVisibleStory
      >[0],
      ctx,
    ),
  ).toBe(false);
  expect(
    acceptsVisibleStory(post, { ...ctx, readerInterests: readerInterests('following', reader) }),
  ).toBe(true);
  expect(
    acceptsVisibleStory(post, {
      ...ctx,
      readerInterests: readerInterests('for_you', { ...reader, interestTags: ['elecciones'] }),
    }),
  ).toBe(true);
});

it('checks institutional bylines and every visible card without suppressing chosen accounts', () => {
  const ctx = { ...reader, readerInterests: readerInterests('for_you', reader) };
  function story(displayName: string, username: string, id = 'stranger') {
    return {
      user: { id, name: { displayName }, username },
      content: { text: 'Gracias a todos.' },
    } as Parameters<typeof acceptsVisibleStory>[0];
  }
  for (const [name, handle] of [
    ['The White House', 'WhiteHouse@x.com'],
    ['Mayor Alex Example', 'citymayor@other.org'],
    ['La Moncloa', 'la_moncloa'],
    ['Ayuntamiento de Ejemplo', 'aytoejemplo@social.test'],
  ]) {
    const post = story(name, handle);
    expect(acceptsVisibleStory(post, ctx)).toBe(false);
    expect(acceptsVisibleStory({ ...story('News', 'news'), quotedPost: post }, ctx)).toBe(false);
    expect(acceptsVisibleStory(story(name, handle, 'friend'), ctx)).toBe(true);
    expect(
      acceptsVisibleStory(post, {
        ...ctx,
        readerInterests: readerInterests('for_you', { ...reader, interestTags: ['politics'] }),
      }),
    ).toBe(true);
  }
  expect(acceptsVisibleStory(story('Mayor de edad', 'cine'), ctx)).toBe(true);
  expect(acceptsVisibleStory(story('White House', 'cafe'), ctx)).toBe(true);
  const links = {
    documents: [{ title: 'Resultados deportivos' }, { title: 'La campaña electoral' }],
  } as Parameters<typeof acceptsVisibleStory>[0];
  expect(acceptsVisibleStory(links, ctx)).toBe(false);
});
