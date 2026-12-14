import { expect, it } from 'bun:test';
import { computeDeterministicScores } from '../services/moderation/contentClassification/spamQuality';
import {
  noisyRecommendation,
  textWeight,
  textHistoryWeight,
} from '../services/quality/textQuality';
const weight = (body: string) =>
  textWeight({ body, structured: false, hasImage: false, hasVideo: false });
it('keeps ordinary links, accents and multilingual prose while discounting repetition and flooding', () => {
  for (const body of [
    'Hoy escribo desde León 🥳',
    '我喜欢在山上看日出。',
    'هذه قصة قصيرة عن البحر',
    'नमस्ते दुनिया',
    'https://news.example.com/@editor',
    'A recommendation https://example.com',
    '📚 🤗',
    '1+2=3; 4×5=20',
    '🎲'.repeat(8) + ' Here is an explanation of how dice work',
  ])
    expect(weight(body)).toBe(1);
  for (const body of [
    'go '.repeat(12),
    '🚀'.repeat(15) + 'win',
    '◼'.repeat(12) + 'hi',
    'a' + '\u0301'.repeat(7) + 'b' + '\u0301'.repeat(7) + 'c' + '\u0301'.repeat(7),
    'https://one.example.com https://two.example.com https://three.example.com',
  ])
    expect(weight(body)).toBeLessThan(1);
  expect(
    textWeight({ body: '🎨'.repeat(12), hasImage: true, structured: false, hasVideo: false }),
  ).toBe(1);
  expect(textHistoryWeight({ sample: 5, noisyTexts: 5 })).toBe(1);
  expect(textHistoryWeight({ sample: 6, noisyTexts: 3 })).toBe(1);
  expect(textHistoryWeight({ sample: 30, noisyTexts: 30 })).toBe(0.7);
});
it('distinguishes a disguised destination from a profile path without opening any URL', () => {
  const masked = 'Take a look at this story https://trust.example.com@other.example.com/story';
  const normal = 'Take a look at this story https://trust.example.com/@other.example.com/story';
  expect(weight(masked)).toBeLessThan(weight(normal));
  expect(computeDeterministicScores(masked, 0).spam).toBeGreaterThan(
    computeDeterministicScores(normal, 0).spam,
  );
});

it('distinguishes floods in video captions from ordinary emoji, code and multilingual captions', () => {
  const noise = (body: string) =>
    noisyRecommendation({ body, structured: false, hasImage: false, hasVideo: true });
  expect(noise('😹😹😹😹😹🎂🎂🎂')).toBe(true);
  expect(noise('🚨🔥🚨 '.repeat(7) + '#URGENTE ' + 'Más información '.repeat(120))).toBe(true);
  expect(noise('🚨⚠️🔴 Atención a la próxima rueda de prensa')).toBe(false);
  expect(noise('🎉'.repeat(20) + ' ¡Felicidades!')).toBe(false);
  expect(noise('CLICK '.repeat(11))).toBe(true);
  expect(noise('https://example.com@other.example.org')).toBe(true);
  for (const body of [
    '',
    '🎂🎂🎂',
    '¡Feliz cumpleaños! 🎂🎂🎂🎂🎂🎂🎂🎂',
    '今天的风景真美',
    '~~~\n' + 'repeat '.repeat(11),
  ])
    expect(noise(body)).toBe(false);
});
