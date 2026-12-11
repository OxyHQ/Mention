/** Reading `.bloom` sources for the repository's frontend guards. */

/** The source with `//` comments blanked (strings, with their `\(…)` interpolations, kept). Lines keep their numbers. */
export function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  const skipString = (j) => {
    let k = j + 1;
    while (k < n) {
      const c = source[k];
      if (c === '\\' && source[k + 1] === '(') {
        let depth = 1;
        k += 2;
        while (k < n && depth > 0) {
          if (source[k] === '"') {
            k = skipString(k);
            continue;
          }
          if (source[k] === '(') depth += 1;
          else if (source[k] === ')') depth -= 1;
          k += 1;
        }
        continue;
      }
      if (c === '\\') {
        k += 2;
        continue;
      }
      if (c === '"' || c === '\n') return k + 1;
      k += 1;
    }
    return k;
  };
  while (i < n) {
    const c = source[i];
    if (c === '"') {
      const end = skipString(i);
      out += source.slice(i, end);
      i = end;
    } else if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? n : end;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
