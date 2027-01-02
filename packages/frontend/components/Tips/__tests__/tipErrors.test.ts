import en from '@/locales/en.json';
import { tipErrorKey } from '../tipErrors';

const refused = (status: number, code?: string) => ({
  isAxiosError: true,
  response: { status, data: code ? { code } : {} },
});

describe('tipErrorKey', () => {
  it.each([
    ['tips-unavailable', 'tips.errors.unavailable'],
    ['creator-not-receiving', 'tips.errors.notReceiving'],
    ['self-tip', 'tips.errors.selfTip'],
    ['blocked', 'tips.errors.blocked'],
    ['amount-too-small', 'tips.errors.amountTooSmall'],
    ['invalid-amount', 'tips.errors.invalidAmount'],
    ['wallet-missing', 'tips.errors.walletMissing'],
    ['already-linked', 'tips.errors.alreadyLinked'],
  ])('maps the server code %s', (code, key) => {
    expect(tipErrorKey(refused(409, code))).toBe(key);
  });

  it('falls back to sign-in for a 401 and to a generic message otherwise', () => {
    expect(tipErrorKey(refused(401))).toBe('tips.errors.signIn');
    expect(tipErrorKey(refused(500))).toBe('tips.errors.generic');
    expect(tipErrorKey(new Error('offline'))).toBe('tips.errors.generic');
    expect(tipErrorKey(refused(409, 'something-new'))).toBe('tips.errors.generic');
  });

  it('only ever names a message the catalog has', () => {
    const errors = en.tips.errors as Record<string, string>;
    for (const code of [
      'tips-unavailable',
      'creator-not-receiving',
      'self-tip',
      'blocked',
      'amount-too-small',
      'invalid-amount',
      'wallet-missing',
      'already-linked',
      'idempotency-conflict',
      'not-found',
    ]) {
      expect(errors[tipErrorKey(refused(409, code)).replace('tips.errors.', '')]).toEqual(
        expect.any(String),
      );
    }
  });
});
