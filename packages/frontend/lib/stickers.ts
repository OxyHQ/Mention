/** Oxy catalogue artwork for the checkout result screens. */
export const EMPTY_STATE_STICKERS = {
  checkoutSuccess: '01a0eadb-3895-7264-97c4-f7aaf2d722ef',
  checkoutFailure: '01a0eadb-7002-7ada-ae9b-12454c282e57',
} as const;

export type EmptyStateStickerName = keyof typeof EMPTY_STATE_STICKERS;
