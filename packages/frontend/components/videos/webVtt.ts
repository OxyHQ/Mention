import { textOutsideTags } from '@/utils/plainText';

/** Plain-text WebVTT sidecars. Expo can select a manifest stream directly but
 * cannot add a loose subtitle file to an already attached native video. */
export interface WatchCue {
  start: number;
  end: number;
  text: string;
}

const timestamp = /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/;
function seconds(value: string) {
  const parts = timestamp.exec(value);
  if (!parts || Number(parts[2]) >= 60 || Number(parts[3]) >= 60) return NaN;
  return (
    Number(parts[1] ?? 0) * 3600 +
    Number(parts[2]) * 60 +
    Number(parts[3]) +
    Number(parts[4]) / 1000
  );
}

export function watchCues(source: string): WatchCue[] {
  const cues: WatchCue[] = [];
  for (const block of source.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = block.trim().split('\n');
    if (/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(lines[0])) continue;
    const index = lines[0].includes('-->') ? 0 : 1;
    const timing = /^(\S+)\s+-->\s+(\S+)/.exec(lines[index] ?? '');
    if (!timing) continue;
    const start = seconds(timing[1]),
      end = seconds(timing[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = textOutsideTags(lines.slice(index + 1).join('\n'), 'vtt')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .trim();
    if (text) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function watchCueAt(cues: readonly WatchCue[], time: number) {
  let start = 0,
    end = cues.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (cues[middle].start <= time) start = middle + 1;
    else end = middle;
  }
  const active = cues[start - 1];
  return active && time < active.end ? active.text : undefined;
}
