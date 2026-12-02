import { existsSync, readFileSync } from 'node:fs';

/**
 * A module's source as a suite that scans it reads it: the TS file the path names or, once the
 * module is written in Bloom's language, its `.bloom` sibling (`X.tsx` is `X.bloom`).
 */
export function moduleSource(file: string): string {
  if (existsSync(file)) return readFileSync(file, 'utf8');
  const bloom = file.replace(/\.tsx?$/, '.bloom');
  if (bloom !== file && existsSync(bloom)) return readFileSync(bloom, 'utf8');
  return readFileSync(file, 'utf8');
}
