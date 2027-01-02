import { PeableError } from '@peable.to/sdk';
import type { TipErrorCode } from '@mention/shared-types/tips';

/** A refused tip operation: the HTTP status and the closed code the routes answer with. */
export class TipError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 503,
    readonly code: TipErrorCode,
  ) {
    super(code);
    this.name = 'TipError';
  }
}

export const tipsUnavailable = () => new TipError(503, 'tips-unavailable');

/**
 * A failed Peable call in the tips vocabulary. Peable's closed refusals that a person can act on
 * (`faircoin_wallet_missing`, `faircoin_amount_too_small`) keep their meaning; everything else, and
 * anything with no answer, is "tips are unavailable", and never carries Peable's message, which is written
 * for an integrator and can name a payer capability.
 */
export function toTipError(error: unknown): TipError {
  if (error instanceof TipError) return error;
  if (error instanceof PeableError) {
    if (error.code === 'faircoin_wallet_missing') return new TipError(409, 'wallet-missing');
    if (error.code === 'faircoin_amount_too_small') return new TipError(422, 'amount-too-small');
    if (error.code === 'receive_key_exists' || error.code === 'receive_key_in_use') {
      return new TipError(409, 'wallet-exists');
    }
    if (error.code === 'identity_wallet_exists') return new TipError(409, 'wallet-identity');
    if (error.code === 'receive_key_invalid' || error.code === 'receive_key_proof_invalid') {
      return new TipError(422, 'wallet-invalid');
    }
  }
  return tipsUnavailable();
}
