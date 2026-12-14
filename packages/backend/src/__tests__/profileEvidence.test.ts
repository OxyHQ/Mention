import { expect, it } from 'bun:test';
import { profileEvidence } from '../services/feed/topicProfiles';

it('uses public role and domain separately, keeping signals bounded', () => {
  expect(profileEvidence('Astrofísica y profesora', 'science')).toBeGreaterThan(
    profileEvidence('Professor', 'science'),
  );
  expect(profileEvidence('CEO', 'science')).toBe(0);
  expect(profileEvidence('CEO', 'tech')).toBeLessThan(
    profileEvidence('CEO, software developer', 'tech'),
  );
  expect(profileEvidence('Periodista', 'journalism')).toBeGreaterThan(0);
  expect(profileEvidence('Professor of astronomy', 'astronomy')).toBeGreaterThan(0);
  expect(profileEvidence('astronomer '.repeat(400), 'science')).toBe(
    profileEvidence('astronomer', 'science'),
  );
  expect(profileEvidence('https://example.com/astronomer', 'science')).toBe(0);
  expect(profileEvidence('tech', 'constructor')).toBe(0);
});

import {
  accountExpertise,
  reputationLift,
  topicActivity,
} from '../services/accounts/accountExpertise';

it('separates self-described roles, account type and subject without famous-name rules', () => {
  const expert = accountExpertise('Astrofísica y profesora de universidad');
  expect(expert.identity).toBe('person');
  expect(expert.professions).toContain('research');
  expect(expert.professions).toContain('academic');
  expect(expert.specialties).toContain('astronomy');
  expect(accountExpertise('An independent newspaper', 'Organization').identity).toBe('media');
  expect(accountExpertise('University of Medicine', 'Organization').identity).toBe('institution');
  expect(accountExpertise('Software company', 'Organization').identity).toBe('company');
  expect(accountExpertise('Co-founder, CEO of an AI company').identity).toBe('person');
  expect(accountExpertise('').identity).toBe('unknown');
  expect(accountExpertise('Economista y periodista').specialties).toContain('economics');
  expect(accountExpertise('Machine learning engineer').specialties).toContain('ai');
  expect(profileEvidence('Footballer', 'football')).toBeGreaterThan(
    profileEvidence('Tennis player', 'football'),
  );
});

it('bounds activity and reputation, keeping undisclosed or unknown standing neutral', () => {
  expect(topicActivity(7, 100, 100)).toBe(topicActivity(1000, 100, 100));
  expect(topicActivity(2, 100, 100)).toBeGreaterThan(topicActivity(2, 100, 86400000 * 20));
  expect(reputationLift()).toBe(0);
  expect(reputationLift('constructor')).toBe(0);
  expect(reputationLift('verified', true)).toBeLessThanOrEqual(0.15);
  expect(reputationLift('high_trust')).toBeGreaterThan(reputationLift('new'));
});

it('does not buy authority by stuffing a promotional bio and still allows a normal profile link', () => {
  expect(
    profileEvidence(
      'SCIENTIST BUY NOW!!!!!!!! https://one.example.com https://two.example.com https://three.example.com',
      'science',
    ),
  ).toBe(0);
  expect(profileEvidence('Scientist https://university.example.com', 'science')).toBeGreaterThan(0);
});

it('recognizes sports desks and specific coaching expertise', () => {
  expect(profileEvidence('Periodista deportivo', 'sports')).toBeGreaterThan(
    profileEvidence('Periodista', 'sports'),
  );
  expect(profileEvidence('Entrenadora de baloncesto', 'basketball')).toBeGreaterThan(
    profileEvidence('Entrenadora de fútbol', 'basketball'),
  );
});
