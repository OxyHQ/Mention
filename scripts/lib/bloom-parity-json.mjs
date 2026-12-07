// JSON text in the shape Biome's formatter keeps (2 spaces; objects always expanded; an array of scalars on one line when it
// fits in `width` columns), so a file written by the parity scripts passes `biome check` without a rewrite.

const scalar = (v) => v === null || typeof v !== 'object';

export function stringify(value, width = 100, depth = 0, prefixLength = 0) {
  const pad = '  '.repeat(depth);
  const inner = '  '.repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every(scalar)) {
      const flat = `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
      if (pad.length + prefixLength + flat.length + 1 <= width) return flat;
    }
    return `[\n${value.map((v) => `${inner}${stringify(v, width, depth + 1)}`).join(',\n')}\n${pad}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined);
    if (keys.length === 0) return '{}';
    return `{\n${keys
      .map(
        (k) =>
          `${inner}${JSON.stringify(k)}: ${stringify(value[k], width, depth + 1, JSON.stringify(k).length + 2)}`,
      )
      .join(',\n')}\n${pad}}`;
  }
  return JSON.stringify(value);
}
