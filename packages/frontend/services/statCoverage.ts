import type { TopicContextSourceAccount } from '@mention/shared-types';
import type { FeedItem } from '@/components/Feed/feedRows';

export const X_HANDLE = /^[a-z0-9_]{1,15}@x\.com$/i;

// X is not a live source of the topicstat engine. Some of these profiles
// nevertheless have a public archive inside Mention. Use only the handles
// declared for this stat and keep their identity in the viewer's feed key.
export function archiveHandles(accounts: TopicContextSourceAccount[]): string {
  const handles = accounts
    .filter(({ platform, handle }) => platform === 'x' && X_HANDLE.test(handle))
    .map(({ handle }) => handle.toLowerCase());
  return [...new Set(handles)].sort().join(',');
}

interface StatCoverage {
  postFilter: (post: FeedItem) => boolean;
}

// An account covers more than one issue and often several countries. Require the
// location and the metric in the author's own words. Don't join a headline to
// somebody else's reply, a link preview, a quoted article or a list of tags.
const gaza = /\bgaza(?:strip)?\b|غزة|غزه|ガザ|加沙|גזה/u;
const children =
  /\b(?:child(?:ren)?|kids?|minors?|bab(?:y|ies)|infants?|ninos?|ninas?|menores?|infantil(?:es)?|nens?|nenes?|nadons?|criancas?|enfants?|bebes?|bambin[ioe]|kinder)\b|اطفال|طفل|رضيع|قاصر|ילדים|儿童|子ども/u;
const deaths =
  /\b(?:kill(?:s|ed|ing|ings)|died|dead|deaths?|fatalities|murder(?:s|ed)|muert[ao]s?|muertes?|muri(?:o|eron)|falleci\w*|asesinad\w*|mato|mataron|matado|morts?|mort[oa]s?|mortes|assassinat\w*|morir\w*|morre\w*|tues?|deces|getotet)\b|قتل|استشه|شهداء|وفاة|נהרג|死亡/u;
const injured =
  /\b(?:injur(?:y|ies|ed)|wound(?:s|ed)?|herid[oa]s?|ferit(?:s|a|es)?|ferid[oa]s?|blesses?|feriti|verletzt\w*)\b|جرح|مصاب|اصاب|נפצע|受伤/u;
const shelter =
  /\b(?:tents?|encampments?|makeshift shelters?|tiendas? de campana|carpas?|tendes? de campanya|tentes?|barracas?|zelten?)\b|خيام|خيم|אוהל|帐篷/u;
const hunger =
  /\b(?:food insecurity|starv(?:e|ing|ation)|famine|hunger|hungry|inseguridad alimentaria|inseguretat alimentaria|inseguranca alimentar|insecurite alimentaire|hambruna|hambre|fam|fome|faim|hungersnot)\b|مجاعة|جوع|انعدام الامن الغذائي|רעב|饥荒/u;
const malnutrition =
  /\b(?:malnutrition|malnourished|acute wasting|desnutri\w*|malnutri\w*|subnutri\w*|unterernahr\w*)\b|سوء التغذية|سوء تغذية|תת תזונה|营养不良/u;

// Short Q&A posts often put the place in the question and the specific
// measure in the answer. Keep both the subject and population as anchors.
// A new location, hashtag or headline is not an answer to that question.
const nutrition = /\b(?:nutrition|nutricion|nutricio|nutricao|nutrizione|ernahrung)\b|تغذية/u;
const answer = /^(?:from|by|with|desde|mediante|a traves|con|amb|avec|grace a|em|com)\b|^من\s/u;
const changeOfPlace =
  /#(?!gaza(?:strip)?\b)|\b(?:in|across|throughout|en|au|dans|em|from)\s+(?!gaza\b|the gaza strip\b)[A-ZÀ-Þ]|(?:^|\s)في\s+(?!غزة|قطاع غزة)/u;

function childNutritionAnswer(question: string, reply?: string) {
  return (
    !!reply &&
    /[?؟]$/u.test(question) &&
    nutrition.test(question) &&
    children.test(question) &&
    answer.test(reply.toLowerCase()) &&
    !changeOfPlace.test(reply) &&
    children.test(reply.toLowerCase()) &&
    malnutrition.test(reply.toLowerCase())
  );
}

function gazaCoverage(metric: RegExp, population?: RegExp): StatCoverage {
  return {
    postFilter(post) {
      if (post.repost?.originalPost) return false;
      const content = post.content;
      // Split before matching to avoid combining an unrelated headline,
      // list of tags, or a change of location with a second sentence.
      const sentences = [content?.title, content?.plainText || content?.text]
        .filter(Boolean)
        .join('. ')
        .replace(/https?:\/\/\S+|@[\w.-]+/giu, ' ')
        .replace(/(?:^|\n)\s*(?:#[^#\s]+\s*)+$/gu, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f\u064b-\u065f]/gu, '')
        .replace(/[?؟]/gu, '$&\n')
        .split(/[.!。;؛\n]+/u)
        .map((sentence) => sentence.trim())
        .filter(Boolean);

      return sentences.some((sentence, index) => {
        const line = sentence.toLowerCase();
        if (!gaza.test(line)) return false;
        const following = sentences[index + 1];
        if (!metric.test(line)) {
          return metric === malnutrition && childNutritionAnswer(line, following);
        }
        if (!population || population.test(line)) return true;
        // Allow a follow-up breakdown of the same metric, never another place.
        if (!following || changeOfPlace.test(following)) return false;
        const next = following.toLowerCase();
        return population.test(next) && metric.test(next);
      });
    },
  };
}

const coverage = new Map<string, StatCoverage>([
  ['killed', gazaCoverage(deaths)],
  ['children', gazaCoverage(deaths, children)],
  ['injured', gazaCoverage(injured)],
  ['displaced', gazaCoverage(shelter)],
  ['food_insecurity', gazaCoverage(hunger)],
  ['child_malnutrition', gazaCoverage(malnutrition, children)],
]);

/** Keyed by the stable source topic, independent of which alias opened the stat. */
export function coverageForStat(topicId: string, statId: string): StatCoverage | undefined {
  return topicId === 'palestine' ? coverage.get(statId) : undefined;
}
