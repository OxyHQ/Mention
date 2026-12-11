import { describe, expect, it } from 'bun:test';
import { readerCountry } from '../../controllers/plusBillingCountry.controller';

describe('the Plus checkout’s billing country from the edge', () => {
  it('is the country Cloudflare places the reader in', () => {
    expect(readerCountry('ES')).toBe('ES');
    expect(readerCountry(' de ')).toBe('DE');
    expect(readerCountry(['FR', 'US'])).toBe('FR');
  });

  it('is no country when Cloudflare does not know one, or the value is not a country code', () => {
    expect(readerCountry(undefined)).toBeNull();
    expect(readerCountry('')).toBeNull();
    expect(readerCountry('XX')).toBeNull();
    expect(readerCountry('T1')).toBeNull();
    expect(readerCountry('ESP')).toBeNull();
    expect(readerCountry('<s>')).toBeNull();
  });
});
