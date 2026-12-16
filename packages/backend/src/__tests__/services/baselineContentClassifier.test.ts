import { topicName, hiddenTopicNames } from '../../services/topics/topicNames';
import { topicSuggestions } from '../../services/topics/topicSuggestions';
import {
  TOPIC_CATEGORIES,
  SUBTOPICS,
  withParentTopics,
} from '../../services/moderation/contentClassification/topicHierarchy';
import { describe, it, expect } from 'bun:test';
import {
  BaselineContentClassifier,
  baselineContentClassifier,
  BASELINE_CLASSIFIER_VERSION,
  type ClassifyInput,
} from '../../services/moderation/BaselineContentClassifier';
import {
  RuleBasedTopicClassifier,
  type TopicClassifier,
  type TopicClassifierInput,
} from '../../services/moderation/contentClassification/TopicClassifier';
import { KEYWORD_TOPIC_RULES } from '../../services/moderation/contentClassification/taxonomy';
import { escapeRegExp } from '@oxy.so/utils/text';
import { deriveRegion } from '../../services/moderation/contentClassification/region';

describe('BaselineContentClassifier', () => {
  describe('languages (multi-language — the single canonical language field)', () => {
    it('keeps a declared language when short text cannot reliably contradict it', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'Hola',
        language: 'es',
      });
      expect(result.languages).toEqual(['es']);
    });

    it('corrects a confidently wrong monolingual federation declaration', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'diesem land hilft nur noch ein flächenbombardement',
        language: 'en',
        languages: ['en'],
        isFederated: true,
      });
      expect(result.languages).toEqual(['de']);
    });

    it('normalizes a BCP-47 provided language to its primary subtag', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'Obrigado!',
        language: 'pt-BR',
      });
      expect(result.languages).toEqual(['pt']);
    });

    it('ignores an unusable provided language and falls back to detection', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'This is a long enough English sentence to be detected reliably.',
        language: 'english', // not a 2-letter subtag
      });
      expect(result.languages).toEqual(['en']);
    });

    it('records a single language for monolingual text (primary first)', async () => {
      const en = await baselineContentClassifier.classify({
        text: 'I love how much faster the feed feels now, this is genuinely great news for everyone.',
      });
      expect(en.languages).toEqual(['en']);

      const es = await baselineContentClassifier.classify({
        text: 'Me encanta lo rápido que va el feed ahora, son muy buenas noticias para toda la comunidad.',
      });
      expect(es.languages).toEqual(['es']);
    });

    it('detects multiple languages in genuinely bilingual text', async () => {
      const result = await baselineContentClassifier.classify({
        text:
          'Hello everyone welcome to my channel today thanks for watching. ' +
          'Hola a todos bienvenidos a mi canal de hoy muchas gracias por ver',
      });
      // Both languages present (order is by detection confidence).
      expect(result.languages).toContain('en');
      expect(result.languages).toContain('es');
      expect(result.languages.length).toBe(2);
    });

    it('does not let the long noise tail leak extra languages into a monolingual post', async () => {
      // the detector scores neighbouring languages for monolingual Spanish; only the
      // top candidate clears the secondary gates, so exactly one language remains.
      const result = await baselineContentClassifier.classify({
        text: 'El zorro marrón rápido salta sobre el perro perezoso cada mañana sin falta alguna.',
      });
      expect(result.languages).toEqual(['es']);
    });

    it('does not let an unrelated multilingual declaration widen discovery', async () => {
      const result = await baselineContentClassifier.classify({
        // English text, but the federating server declared es + en: only the
        // language the body verifies is kept.
        text: 'This text is in English but the source declared two languages.',
        languages: ['es', 'en'],
      });
      expect(result.languages).toEqual(['en']);
    });

    it('verifies each declared language against the rendition written in it', async () => {
      const english = 'We are rolling out the new account settings to everyone this week.';
      const spanish = 'Esta semana activamos la nueva configuración de la cuenta para todos.';
      const bilingual = await baselineContentClassifier.classify({
        text: english,
        languages: ['en', 'es'],
        renditions: [
          { tag: 'en', text: english },
          { tag: 'es', text: spanish },
        ],
      });
      expect(bilingual.languages).toEqual(['en', 'es']);

      // A rendition tagged `es` whose body is English proves nothing about Spanish.
      const mislabelled = await baselineContentClassifier.classify({
        text: english,
        languages: ['en', 'es'],
        renditions: [
          { tag: 'en', text: english },
          { tag: 'es', text: 'This is still English, only the tag says otherwise.' },
        ],
      });
      expect(mislabelled.languages).toEqual(['en']);
    });

    it('merges the singular `language` (leading) with the declared `languages` list, deduped + normalized', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'irrelevant — declared set is authoritative',
        language: 'pt-BR',
        languages: ['pt', 'en-US'],
      });
      // pt-BR + pt (dup) + en-US → {pt, en}; the English body verifies only `en`.
      expect(result.languages).toEqual(['en']);
    });

    it('caps the recorded languages at the configured maximum', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'x',
        languages: ['en', 'es', 'fr', 'de', 'it'],
      });
      expect(result.languages).toEqual([]);
    });

    it('uses Japanese script over a bogus English primary declaration', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'これは日本語で書かれた投稿です。おすすめに正しく分類される必要があります。',
        language: 'en',
        languages: ['en', 'ja'],
      });
      expect(result.languages).toEqual(['ja']);
    });

    it('does not guess Chinese from ambiguous Han script mixed with Latin text', async () => {
      const result = await baselineContentClassifier.classify({
        text: '这是一个中文帖子，其中包含 Mention 和其他英文名称。',
        language: 'en',
      });
      expect(result.languages).toEqual([]);
    });

    it('detects plain prose written in short clauses, with links, placeholders and markdown', async () => {
      const spanish = await baselineContentClassifier.classify({
        text: 'Nos estamos convirtiendo en un fediverso de ascensor: buenos días, qué tal y hasta la próxima planta',
      });
      expect(spanish.languages).toEqual(['es']);

      const english = await baselineContentClassifier.classify({
        text: 'What a long day. Tomorrow, more. ✨ **Thanks** [mention:0190c0de] https://github.com/OxyHQ/Mention/pull/1466',
      });
      expect(english.languages).toEqual(['en']);
    });

    it('detects Catalan as Catalan, not as French or Spanish', async () => {
      const result = await baselineContentClassifier.classify({
        text: "Avui fa un dia molt bonic i anirem a la platja amb els nens i després dinarem a casa de l'àvia.",
      });
      expect(result.languages).toEqual(['ca']);
    });

    it('keeps a carried language on short text and overrules it only on strong evidence', async () => {
      // Six German words: too little to call German anything else, whether the
      // origin declared `en` or the post is already classified `de`.
      const short = 'wir müssen die dinge bananen nennen';
      expect(
        (await baselineContentClassifier.classify({ text: short, language: 'en' })).languages,
      ).toEqual(['en']);
      expect(
        (
          await baselineContentClassifier.classify({
            text: short,
            language: 'en',
            previousLanguages: ['de'],
          })
        ).languages,
      ).toEqual(['de']);
      // A full English sentence is ample to correct an origin's `de` default.
      const long = "Ok. This may explain a lot of people's reaction to meeting me, honestly.";
      expect(
        (await baselineContentClassifier.classify({ text: long, language: 'de' })).languages,
      ).toEqual(['en']);
    });

    it('does not read a quoted Japanese word as a Japanese post', async () => {
      const result = await baselineContentClassifier.classify({
        text: '3) THE CAMPHOR CEILING🌳 The 3rd floor of Kinkaku-ji (きんかくじ) was famed for its ceiling, made of camphor wood and covered in gold leaf.',
        language: 'en',
      });
      expect(result.languages).toEqual(['en']);
    });

    it('does not recommend an undeclared language when detection is uncertain', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'Mi estas tre feliĉa hodiaŭ kaj parolas kun ĉiuj miaj amikoj.',
      });
      expect(result.languages).toEqual([]);
    });

    it('returns an empty languages array when no language is determinable', async () => {
      expect((await baselineContentClassifier.classify({ text: 'hi' })).languages).toEqual([]);
      expect((await baselineContentClassifier.classify({ text: 'short one' })).languages).toEqual(
        [],
      );
      expect((await baselineContentClassifier.classify({ text: '🔥🔥🔥' })).languages).toEqual([]);
      expect((await baselineContentClassifier.classify({ text: '' })).languages).toEqual([]);
      expect((await baselineContentClassifier.classify({})).languages).toEqual([]);
    });
  });

  describe('hashtagsNorm', () => {
    it('normalizes inline + provided hashtags (lowercase, no #, deduped)', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'Loving #Tech and #tech today',
        hashtags: ['#Design'],
      });
      expect(result.hashtagsNorm).toContain('tech');
      expect(result.hashtagsNorm).toContain('design');
      // 'tech' appears twice in text but is deduped.
      expect(result.hashtagsNorm.filter((t) => t === 'tech')).toHaveLength(1);
    });

    it('applies the alias map (artificialintelligence/ml/llm -> ai)', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'big update #ArtificialIntelligence',
        hashtags: ['ml', 'LLM'],
      });
      expect(result.hashtagsNorm).toContain('ai');
      expect(result.hashtagsNorm).not.toContain('artificialintelligence');
      expect(result.hashtagsNorm).not.toContain('ml');
      expect(result.hashtagsNorm).not.toContain('llm');
      // All three aliases collapse to a single 'ai'.
      expect(result.hashtagsNorm.filter((t) => t === 'ai')).toHaveLength(1);
    });

    it('returns an empty array when there are no hashtags', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'no tags here' })).hashtagsNorm,
      ).toEqual([]);
    });
  });

  describe('topics (rule-based)', () => {
    it('maps canonical hashtags to topic slugs', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'check this out #photography #music',
      });
      expect(result.topics).toContain('photography');
      expect(result.topics).toContain('music');
    });

    it('maps aliased hashtags to topics (ai)', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'cool #machinelearning demo',
      });
      expect(result.topics).toContain('ai');
    });

    it('maps keyword/phrase matches in text to topic slugs', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'We just shipped a new feature using a neural network and a large language model.',
      });
      expect(result.topics).toContain('ai');
    });

    it('uses whole-word matching (no substring false positives)', async () => {
      // "start" must NOT trigger the 'art' topic; "scarttle" must not trigger 'art'.
      const result = await baselineContentClassifier.classify({
        text: 'we will start the scartttle soon',
      });
      expect(result.topics).not.toContain('art');
    });

    it('returns [] when nothing matches', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'just saying hello to my friends' }))
          .topics,
      ).toEqual([]);
    });

    it('dedupes topics from overlapping hashtag + keyword signals', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'a recipe for the best restaurant cuisine #food',
      });
      expect(result.topics.filter((t) => t === 'food')).toHaveLength(1);
    });

    it('maps expanded aliased hashtags to topics (chatgpt → ai, f1 → sports, netflix → entertainment)', async () => {
      expect((await baselineContentClassifier.classify({ text: 'wow #chatgpt' })).topics).toContain(
        'ai',
      );
      expect((await baselineContentClassifier.classify({ text: 'race day #f1' })).topics).toContain(
        'sports',
      );
      expect(
        (await baselineContentClassifier.classify({ text: 'binge #netflix' })).topics,
      ).toContain('entertainment');
    });

    it('maps expanded keyword phrases to topics (federal reserve → finance, supreme court → politics)', async () => {
      expect(
        (
          await baselineContentClassifier.classify({
            text: 'the federal reserve held interest rate steady today',
          })
        ).topics,
      ).toContain('finance');
      expect(
        (
          await baselineContentClassifier.classify({
            text: 'the supreme court issued a major ruling this morning',
          })
        ).topics,
      ).toContain('politics');
    });
  });

  describe('region (best-effort, nullable)', () => {
    it('derives region from a ccTLD federated instance', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'hallo welt, das ist ein test',
        isFederated: true,
        instanceDomain: 'social.example.de',
      });
      expect(result.region).toBe('DE');
    });

    it('derives region from a known national instance host', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'a federated post from japan',
        isFederated: true,
        instanceDomain: 'mstdn.jp',
      });
      expect(result.region).toBe('JP');
    });

    it('returns undefined for a global instance even on a generic TLD', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'a federated post from the flagship',
        isFederated: true,
        instanceDomain: 'mastodon.social',
      });
      expect(result.region).toBeUndefined();
    });

    it('does not derive region from instance for non-federated posts', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'a native post',
        isFederated: false,
        instanceDomain: 'social.example.de',
      });
      expect(result.region).toBeUndefined();
    });

    it('falls back to author locale region when no instance signal', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'a native post with a locale',
        authorLocale: 'es-ES',
      });
      expect(result.region).toBe('ES');
    });

    it('returns undefined when no region signal exists', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'no signals at all' })).region,
      ).toBeUndefined();
    });
  });

  describe('sensitive', () => {
    it('passes the provided sensitive flag through when there is no NSFW signal', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'x', sensitive: true })).sensitive,
      ).toBe(true);
      expect(
        (await baselineContentClassifier.classify({ text: 'x', sensitive: false })).sensitive,
      ).toBe(false);
      expect((await baselineContentClassifier.classify({ text: 'x' })).sensitive).toBeUndefined();
    });

    it('marks a post sensitive from an NSFW hashtag in the provided array (source NOT flagged)', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'check out my latest',
        hashtags: ['#NSFW'],
        // sensitive intentionally omitted: the federating source did not flag it.
      });
      expect(result.sensitive).toBe(true);
    });

    it('marks a post sensitive from an NSFW hashtag parsed from the text (source NOT flagged)', async () => {
      const result = await baselineContentClassifier.classify({
        text: 'come see more #porn here',
      });
      expect(result.sensitive).toBe(true);
    });

    it('matches NSFW hashtags case-insensitively and with a leading #', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'a', hashtags: ['OnlyFans'] })).sensitive,
      ).toBe(true);
      expect(
        (await baselineContentClassifier.classify({ text: 'hot #XXX content' })).sensitive,
      ).toBe(true);
    });

    it('keeps the source sensitive flag even when there are no NSFW hashtags', async () => {
      expect(
        (
          await baselineContentClassifier.classify({
            text: 'ordinary text',
            sensitive: true,
            hashtags: ['tech'],
          })
        ).sensitive,
      ).toBe(true);
    });

    it('does NOT mark a clean post sensitive (non-NSFW hashtags pass through unchanged)', async () => {
      expect(
        (await baselineContentClassifier.classify({ text: 'a normal post #tech #music' }))
          .sensitive,
      ).toBeUndefined();
      expect(
        (
          await baselineContentClassifier.classify({
            text: 'a normal post',
            sensitive: false,
            hashtags: ['art'],
          })
        ).sensitive,
      ).toBe(false);
    });
  });

  describe('deterministic scores', () => {
    it('includes finite 0..1 spam/quality/toxicity scores in the output', async () => {
      const { scores } = await baselineContentClassifier.classify({
        text: 'A perfectly ordinary post about my day.',
      });
      for (const value of [scores.spam, scores.quality, scores.toxicity]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    });

    it('scores a hashtag-dump post as spammy (using the canonical hashtag count)', async () => {
      const clean = await baselineContentClassifier.classify({
        text: 'just a normal sentence with real words and no spam at all',
      });
      const dump = await baselineContentClassifier.classify({
        text: 'check #a #b #c #d #e #f #g #h',
      });
      expect(dump.scores.spam).toBeGreaterThan(clean.scores.spam);
    });

    it('scores substantive prose higher quality than a one-word post', async () => {
      const tiny = await baselineContentClassifier.classify({ text: 'lol' });
      const substantive = await baselineContentClassifier.classify({
        text: 'I spent the afternoon refactoring the feed ranking. It is finally clean. Very happy with the result!',
      });
      expect(substantive.scores.quality).toBeGreaterThan(tiny.scores.quality);
    });
  });

  describe('version + classifiedAt', () => {
    it('stamps the ruleset version', async () => {
      expect((await baselineContentClassifier.classify({ text: 'x' })).version).toBe(
        BASELINE_CLASSIFIER_VERSION,
      );
    });

    it('is at v11 (uncertain language membership fails closed)', async () => {
      expect(BASELINE_CLASSIFIER_VERSION).toBe(11);
    });

    it('stamps an ISO classifiedAt timestamp', async () => {
      const at = (await baselineContentClassifier.classify({ text: 'x' })).classifiedAt;
      expect(typeof at).toBe('string');
      expect(Number.isNaN(Date.parse(at))).toBe(false);
    });
  });

  describe('purity', () => {
    it('does not mutate its input', async () => {
      const input: ClassifyInput = {
        text: 'a post about #tech and music',
        hashtags: ['#Design'],
        language: 'en',
        sensitive: true,
        isFederated: true,
        instanceDomain: 'example.de',
        authorLocale: 'de-DE',
      };
      const snapshot = JSON.parse(JSON.stringify(input));
      await baselineContentClassifier.classify(input);
      expect(input).toEqual(snapshot);
    });

    it('is deterministic for the same input', async () => {
      const input: ClassifyInput = {
        text: 'a recipe for great food #food',
        isFederated: true,
        instanceDomain: 'm.fr',
      };
      const a = await baselineContentClassifier.classify(input);
      const b = await baselineContentClassifier.classify(input);
      // classifiedAt is a timestamp; compare everything else.
      const { classifiedAt: _a, ...restA } = a;
      const { classifiedAt: _b, ...restB } = b;
      expect(restA).toEqual(restB);
    });
  });

  describe('TopicClassifier is swappable', () => {
    it('uses an injected topic classifier instead of the rule-based default', async () => {
      const calls: TopicClassifierInput[] = [];
      const stub: TopicClassifier = {
        classify(input) {
          calls.push(input);
          return ['injected-topic'];
        },
      };
      const classifier = new BaselineContentClassifier(stub);
      const result = await classifier.classify({
        text: 'this would normally map to #tech',
        hashtags: ['tech'],
      });

      expect(result.topics).toEqual(['injected-topic']);
      // The stub received normalized inputs (lowercased text + canonical hashtags).
      expect(calls).toHaveLength(1);
      expect(calls[0].hashtagsNorm).toContain('tech');
      expect(calls[0].text).toBe('this would normally map to #tech'.toLowerCase());
    });
  });
});

describe('RuleBasedTopicClassifier (direct)', () => {
  const classifier = new RuleBasedTopicClassifier();

  it('distinguishes Spanish shoes from the sport without suppressing other evidence', () => {
    const classify = (text: string, hashtagsNorm: string[] = []) =>
      classifier.classify({ text, hashtagsNorm });
    for (const text of ['Recuperó los tenis', 'MIS TENIS nuevos', 'Un par de tenis']) {
      expect(classify(text)).not.toContain('tennis');
      expect(classify(text)).not.toContain('sports');
    }
    expect(classify('Mis tenis para jugar al tenis')).toEqual(['sports', 'tennis']);
    expect(classify('Unos tenis', ['tenis'])).toEqual(['sports', 'tennis']);
    expect(classify('Usó sus tenis en Wimbledon')).toEqual(['sports', 'tennis']);
  });

  it('separates fiction and police investigations from scientific research', () => {
    const classify = (text: string) => classifier.classify({ text, hashtagsNorm: [] });
    for (const text of [
      'Una novela de ciencia ficción',
      'A science-fiction novel',
      'Los investigadores del caso',
    ]) {
      expect(classify(text)).not.toContain('science');
    }
    expect(classify('La física cuántica en el cine de ciencia ficción')).toContain('science');
    expect(classify('Science fiction and the solar system')).toContain('astronomy');
  });

  it('keeps Spanish scientific specialities connected to their parent and separate from siblings', () => {
    for (const [text, child] of [
      ['Mecánica cuántica y física de partículas', 'physics'],
      ['Un láser de neutrinos', 'physics'],
      ['Superconductividad a alta temperatura', 'physics'],
      ['La energía oscura y la expansión del universo', 'physics'],
      ['Gravitational waves', 'physics'],
      ['Un mecanismo biológico compartido', 'biology'],
      ['El hábitat de Homo erectus', 'biology'],
      ['New research on gene expression', 'biology'],
      ['Dos orbitadores de una misión espacial', 'astronomy'],
      ['Biología molecular y secuenciación del genoma', 'biology'],
      ['Un nuevo exoplaneta en el observatorio astronómico', 'astronomy'],
    ]) {
      expect(classifier.classify({ text, hashtagsNorm: [] })).toEqual(['science', child]);
    }
  });

  it('accepts the Spanish physics label as a tag without matching the adjective in prose', () => {
    const text = 'Actividad física, educación física y persona física';
    expect(classifier.classify({ text, hashtagsNorm: [] })).not.toContain('physics');
    expect(classifier.classify({ text: '', hashtagsNorm: ['física'] })).toEqual([
      'science',
      'physics',
    ]);
  });

  it('matches the exhaustive Unicode rules in taxonomy order for every term and overlapping phrase', () => {
    const rules = [
      ...KEYWORD_TOPIC_RULES,
      ...SUBTOPICS.map((t) => ({
        topic: t.slug,
        keywords: [t.en, t.es, ...t.terms],
      })),
    ];
    const word = String.raw`[\p{L}\p{M}\p{N}_]`;
    const exhaustive = rules.map(({ topic, keywords }) => ({
      topic,
      pattern: new RegExp(
        '(?<!' + word + ')(?:' + keywords.map(escapeRegExp).join('|') + ')(?!' + word + ')',
        'iu',
      ),
    }));
    const terms = rules.flatMap(({ keywords }) => [...keywords]);
    for (const [i, term] of terms.entries()) {
      const text = [terms[terms.length - 1 - i], term.toUpperCase(), term + 'extra'].join(' — ');
      const hits = exhaustive.filter(({ pattern }) => pattern.test(text)).map(({ topic }) => topic);
      expect(classifier.classify({ text, hashtagsNorm: [] })).toEqual(withParentTopics(hits));
    }
  });

  it('returns [] for empty input', async () => {
    expect(classifier.classify({ text: '', hashtagsNorm: [] })).toEqual([]);
  });

  it('orders hashtag-driven topics before keyword-driven topics', async () => {
    const topics = classifier.classify({
      text: 'this is about basketball and the world cup',
      hashtagsNorm: ['music'],
    });
    expect(topics[0]).toBe('music'); // from hashtag, added first
    expect(topics).toContain('sports'); // from keyword
  });
});

describe('deriveRegion (direct)', () => {
  it('prefers federated instance over locale', async () => {
    expect(deriveRegion({ isFederated: true, instanceDomain: 'x.fr', authorLocale: 'de-DE' })).toBe(
      'FR',
    );
  });

  it('uses locale when instance yields nothing', async () => {
    expect(
      deriveRegion({ isFederated: true, instanceDomain: 'x.com', authorLocale: 'de-DE' }),
    ).toBe('DE');
  });

  it('returns undefined when both are unknown', async () => {
    expect(deriveRegion({ isFederated: true, instanceDomain: 'x.com' })).toBeUndefined();
    expect(deriveRegion({})).toBeUndefined();
  });
});

describe('welcome taxonomy', () => {
  const classifier = new RuleBasedTopicClassifier();
  const classify = (text: string) => classifier.classify({ text, hashtagsNorm: [] });
  const examples = {
    animals: ['wildlife', 'fauna'],
    art: ['painting', 'acuarela'],
    books: ['book club', 'novela'],
    comedy: ['comedy', 'comedia'],
    comics: ['graphic novel', 'cómic'],
    culture: ['museum', 'teatro'],
    dev: ['programming', 'programación'],
    education: ['university', 'educación'],
    finance: ['stock market', 'inflación'],
    food: ['recipe', 'receta'],
    gaming: ['gameplay', 'videojuegos'],
    journalism: ['journalist', 'periodista'],
    movies: ['film festival', 'película'],
    music: ['concert', 'música'],
    nature: ['waterfall', 'naturaleza'],
    news: ['breaking news', 'última hora'],
    pets: ['kitten', 'mi gato'],
    photography: ['photography', 'fotografía'],
    politics: ['election', 'elecciones'],
    science: ['astronomy', 'astronomía'],
    sports: ['soccer', 'fútbol'],
    tech: ['software', 'tecnología'],
    tv: ['tv series', 'televisión'],
    writers: ['creative writing', 'escritura creativa'],
  };
  for (const [topic, pair] of Object.entries(examples))
    it('matches ' + topic + ' in English and Spanish', () => {
      for (const word of pair)
        expect(classify(word.toUpperCase().normalize('NFD'))).toContain(topic);
    });
  it('ignores handles, URLs, privacy policy and partial words', () => {
    expect(
      classify(
        'https://example.com/election @senate privacy policy preelecciones cooking with simulators',
      ),
    ).toEqual([]);
  });
});

it('every initial suggestion classifies under itself and its parent, even with no learned neighbours', () => {
  const classifier = new RuleBasedTopicClassifier();
  for (const slug of TOPIC_CATEGORIES) {
    const chips = topicSuggestions(slug, [], 5, 'es-ES');
    expect(chips.length).toBeGreaterThan(0);
    for (const { topic } of chips) {
      const result = classifier.classify({ text: topic.displayName ?? '', hashtagsNorm: [] });
      expect(result).toContain(topic.slug);
      expect(result).toContain(slug);
    }
  }
  expect(new Set(SUBTOPICS.map((t) => t.slug)).size).toBe(SUBTOPICS.length);
  expect(withParentTopics(['foreign_policy', 'politics'])).toEqual(['politics', 'foreign-policy']);
  expect(
    topicSuggestions('sports', [{ topic: { slug: 'basketball' }, score: 1 }], 2).map(
      (i) => i.topic.slug,
    ),
  ).toEqual(['basketball', 'football']);
});

it('uses the same reviewed spelling variants for topic tags, selectors and hidden names', () => {
  const classifier = new RuleBasedTopicClassifier();
  const classify = (text: string, hashtagsNorm: string[] = []) =>
    classifier.classify({ text, hashtagsNorm });
  expect(classify('', ['astronomia'])).toEqual(['science', 'astronomy']);
  expect(topicName('InteligenciaArtificial')).toBe('ai');
  expect(hiddenTopicNames(['ciencia']).has('astronomia')).toBe(true);
  expect(classify('Receta médica')).not.toContain('food');
  expect(classify('Receta electrónica. El menú del día')).toContain('food');
  expect(classify('Actividad física para todos')).not.toContain('science');
});
