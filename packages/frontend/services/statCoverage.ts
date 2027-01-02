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

function gazaCoverage(metric: RegExp, population?: RegExp): StatCoverage {
  return {
    postFilter(post) {
      if (post.repost?.originalPost) return false;
      const content = post.content;
      const text = [content?.title, content?.plainText || content?.text]
        .filter(Boolean)
        .join('. ')
        .replace(/https?:\/\/\S+|@[\w.-]+/giu, ' ')
        .replace(/(?:^|\n)\s*(?:#[^#\s]+\s*)+$/gu, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f\u064b-\u065f]/gu, '')
        .toLowerCase();
      // One sentence must describe the metric in Gaza. For a breakdown by
      // age, the following sentence may give the breakdown of that same toll.
      const sentences = text.split(/[.!?؟。;؛\n]+/u).filter((line) => line.trim().length > 0);
      return sentences.some((line, index) => {
        if (!gaza.test(line) || !metric.test(line)) return false;
        if (!population || population.test(line)) return true;
        const next = sentences[index + 1];
        return !!next && population.test(next) && metric.test(next);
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
