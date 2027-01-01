/**
 * Extract display text in one pass. This feeds React text nodes and composer
 * fields only. It does not produce HTML. Keep math and hearts like "2 < 4"
 * and "<3". Quotes in HTML attributes may contain a literal >, while speech
 * labels in WebVTT can contain apostrophes.
 */
export function textOutsideTags(value: string, syntax: 'html' | 'vtt'): string {
  let text = '';
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '<') continue;
    const next = value[i + 1] ?? '';
    const timestamp = syntax === 'vtt' && /[0-9]/.test(next) && value[i + 3] === ':';
    if (!timestamp && !/[a-zA-Z/!?]/.test(next)) continue;

    text += value.slice(start, i);
    let quote = '';
    for (i++; i < value.length; i++) {
      const char = value[i];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '>') {
        break;
      } else if (syntax === 'html' && (char === '"' || char === "'")) {
        quote = char;
      }
    }
    start = i + 1;
  }
  return start === 0 ? value : text + value.slice(start);
}
