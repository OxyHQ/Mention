import { normalizeApiError } from '@/utils/apiError';

/** The translation key (under `tips.errors`) for what the tip routes refused with, by their closed codes. */
const ERROR_KEYS: Record<string, string> = {
  'tips-unavailable': 'unavailable',
  'creator-not-receiving': 'notReceiving',
  'self-tip': 'selfTip',
  blocked: 'blocked',
  'amount-too-small': 'amountTooSmall',
  'invalid-amount': 'invalidAmount',
  'wallet-missing': 'walletMissing',
  'already-linked': 'alreadyLinked',
  'idempotency-conflict': 'generic',
  'not-found': 'notReceiving',
};

export function tipErrorKey(error: unknown): string {
  const { code, status } = normalizeApiError(error);
  const known = code ? ERROR_KEYS[code] : undefined;
  if (known) return `tips.errors.${known}`;
  return status === 401 ? 'tips.errors.signIn' : 'tips.errors.generic';
}
