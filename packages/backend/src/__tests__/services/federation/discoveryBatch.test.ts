import { expect, it } from 'vitest';
import { diverseBatch } from '../../../services/federation/discoveryBatch';
import { publicCoverage } from '../../../services/accounts/publicCoverage';

it('keeps queue progress and balances the remaining discovery quota by subject, language and quality', () => {
  const actor = (subject: string, language: string, quality = 1) => ({
    subject,
    language,
    quality,
    recurring: true,
  });
  const oldest = actor('', ''),
    a = actor('politics', 'en'),
    b = actor('politics', 'en'),
    c = actor('politics', 'en');
  const science = actor('science', 'en'),
    sports = actor('sports', 'es'),
    noisy = actor('music', 'es', 0.4);
  const queue = [oldest, a, b, c, noisy, science, sports];
  expect(diverseBatch(queue, 4)).toEqual([oldest, a, sports, science]);
  expect(diverseBatch(queue, 0)).toEqual([]);
  expect(queue.length).toBe(7);
});

it('requires more than one day and groups related labels before counting', () => {
  const sample = (day: number, language: string, subject: string) => ({
    author: 'a',
    when: new Date(day * 86400000),
    languages: [language],
    topics: [subject],
  });
  const author = publicCoverage([
    sample(0, 'es', 'fútbol'),
    sample(1, 'es', 'basketball'),
    sample(2, 'en', 'music'),
    sample(2, 'en', 'music'),
  ]).get('a');
  expect(author).toEqual({ languages: ['es'], subjects: ['sports'], pairs: ['es:sports'] });
});

it('fills a missing language and subject combination only with recurring paired evidence', () => {
  const author = (language: string, subject: string) => ({
    language,
    subject,
    recurring: true,
    quality: 1,
    pairs: [language + ':' + subject],
  });
  const a = author('es', 'politics'),
    b = author('en', 'science');
  const c = author('en', 'science'),
    d = author('es', 'politics');
  const e = author('es', 'science');
  expect(diverseBatch([a, b, c, d, e], 4)).toEqual([a, b, e, c]);
  const vote = (day: number, language: string, tag: string) => ({
    author: 'multi',
    when: new Date(day * 86400000),
    topics: null,
    languages: [language],
    tags: [tag],
  });
  const multi = publicCoverage([
    vote(1, 'en', 'science'),
    vote(2, 'en', 'Astronomía'),
    vote(1, 'es', 'música'),
    vote(2, 'es', 'music'),
    vote(3, 'es', 'science'),
  ]).get('multi');
  expect(multi?.pairs).toEqual(['en:science', 'es:music']);
});
