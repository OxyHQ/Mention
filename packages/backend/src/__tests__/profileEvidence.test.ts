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
