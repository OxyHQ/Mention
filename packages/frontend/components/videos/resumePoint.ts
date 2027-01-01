/** Bloom's ResumeBar convention. Deep links with an explicit time bypass it. */
const MIN_SECONDS = 5;
const END_SECONDS = 10;

export function resumePoint(position?: number, duration?: number | null) {
  if (!position || !Number.isFinite(position) || position < MIN_SECONDS) return;
  if (duration && duration > 0 && position >= duration - END_SECONDS) return;
  return position;
}

export function watchedShare(position?: number, duration?: number | null) {
  if (!duration || duration <= 0 || !Number.isFinite(duration)) return;
  const seconds = resumePoint(position);
  if (seconds === undefined) return;
  return seconds >= duration - END_SECONDS ? 1 : seconds / duration;
}
