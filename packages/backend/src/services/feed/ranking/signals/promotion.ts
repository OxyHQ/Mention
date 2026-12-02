/** Paid weight depends only on the campaign budget and pace. */
export function promotionMultiplierFor(
  promotions: ReadonlyMap<string, { multiplier: number }>,
  postId: string,
): number {
  return promotions.get(postId)?.multiplier ?? 1;
}
