import { clsx, type ClassValue } from 'clsx';

/**
 * Joins class names, dropping the falsy ones (`clsx`). It does not resolve
 * conflicts: give each property ONE class (a ternary, not a base class plus an
 * override). It was `twMerge(clsx(...))`; no call site passed a conflicting
 * pair once the emoji tab's border and the article card's width became
 * either/or, so tailwind-merge (31 KB of startup JavaScript on web, 31 KB of
 * the Android bundle) only deduplicated what it was given.
 */
export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}
