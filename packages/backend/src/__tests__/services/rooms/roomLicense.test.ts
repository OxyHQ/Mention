import { describe, expect, it } from 'vitest';
import { licenseAllowsPromotion } from '../../../services/rooms/roomLicense';

const at = (name: string, url = 'https://station.example/') =>
  licenseAllowsPromotion({ name, url });

describe('licenseAllowsPromotion', () => {
  it('refuses every noncommercial licence, as the stations on air write them', () => {
    for (const name of [
      'CC BY-NC-SA 2.0 DE',
      'CC BY-NC-SA 4.0',
      'CC BY-NC-SA',
      'CC BY-NC 4.0',
      'cc-by-nc-nd-3.0',
      'Creative Commons Attribution-NonCommercial-ShareAlike 4.0',
    ]) {
      expect(at(name), name).toBe(false);
    }
    expect(at('CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-nc-sa/4.0/')).toBe(false);
  });

  it('allows the licences that permit commercial use', () => {
    for (const name of ['CC BY 4.0', 'CC BY-SA 3.0 ES', 'CC-BY-ND-2.0', 'CC0 1.0', 'CC BY']) {
      expect(at(name), name).toBe(true);
    }
  });

  it('refuses a licence it does not know', () => {
    for (const name of ['Custom licence', 'All rights reserved', '']) {
      expect(at(name), name).toBe(false);
    }
  });
});
