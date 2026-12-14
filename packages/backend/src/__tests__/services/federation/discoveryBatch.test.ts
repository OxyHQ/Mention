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
  expect(author).toEqual({ languages: ['es'], subjects: ['sports'] });
});
