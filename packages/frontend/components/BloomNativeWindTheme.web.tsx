import type React from 'react';

/**
 * The web half of `./BloomNativeWindTheme`: its children, as they are.
 *
 * On web the preset's `BloomNativeWindTheme` publishes nothing (Bloom writes its
 * tokens as CSS variables on the document and on each colour scope's element)
 * and only renders its children. It is plain CommonJS, though, and its
 * `require('@oxy.so/bloom/theme')` resolved to Bloom's CommonJS build: a second
 * copy of Bloom's theme, colour engine and font loader (~170 KB) in the root
 * layout chunk every page preloads, beside the ES module copy the app uses,
 * plus a second set of Bloom's font files in the export. Nothing on web reads
 * the context that copy provided, so this renders the same tree without it.
 */
export function BloomNativeWindTheme({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
