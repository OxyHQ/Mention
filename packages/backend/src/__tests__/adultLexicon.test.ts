/**
 * What the search-eligibility lexicon calls adult, and the everyday words it
 * must leave alone.
 */
import { describe, expect, it } from 'vitest';
import {
  isAdultHandle,
  isAdultHashtag,
  isAdultText,
} from '../services/moderation/contentClassification/adultLexicon';

describe('adult hashtags', () => {
  it.each(
    (
      'bigass bigboobs BigCock cum cumcum eroticHypnosis eroticmusings feetfetish footfetish ' +
      'fetishgay fetishgear chemsex fuck dick cock #NSFW porn gayporn big_tits 𝐍𝐒𝐅𝐖'
    ).split(' '),
  )('%s is adult', (tag) => {
    expect(isAdultHashtag(tag)).toBe(true);
  });

  it.each(
    (
      'sussex essex cocktail peacock hitchcock dickens mobydick cumbria cumulus cumin cumpleaños ' +
      'foodporn earthporn cabinporn passion class assassin analysis canal pussycat pussywillow ' +
      'beslut slutet nudelsalat milfordsound neuroticism bluetit therapist'
    ).split(' '),
  )('%s is not', (tag) => {
    expect(isAdultHashtag(tag)).toBe(false);
  });
});

describe('adult text', () => {
  it.each([
    'SUOIRESNU нарисовал NSFW анимацию с рыбой',
    'I have some nice big tits!! onlyfans.com/someone',
    'Posts are 18+ only',
    'New set 🔞',
    'free porn here',
    'having a good time #feetfetish',
    'エロ画像まとめ',
  ])('flags %j', (text) => {
    expect(isAdultText(text)).toBe(true);
  });

  it.each([
    'Magna cum laude from the University of Sussex',
    'Dick Cheney read Moby Dick over a cocktail',
    'The app needs iOS 18+ and Node 18+',
    'We have 18+ years of experience; 18 + 4 is 22; tickets $18+',
    'Pussy willows in Scunthorpe, love you xxx',
    'Big dick energy in the analysis class',
  ])('leaves %j alone', (text) => {
    expect(isAdultText(text)).toBe(false);
  });
});

describe('adult handles', () => {
  it.each([
    'nsfwdrawings@bsky.social',
    'my.onlyfans.page@bsky.social',
    'kit@mastodon.porn',
    '@big_boobs@example.social',
  ])('%s is adult', (handle) => {
    expect(isAdultHandle(handle)).toBe(true);
  });

  it.each([
    'dick@example.social',
    'sussexyouth@bsky.social',
    'cocktails.bsky.social@bsky.social',
    'foodporn.bsky.social@bsky.social',
    'pussycatlover@example.social',
    'cumbria_news@x.com',
  ])('%s is not', (handle) => {
    expect(isAdultHandle(handle)).toBe(false);
  });
});
