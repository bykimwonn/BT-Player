export type Cue = { start: number; end: number; text: string };

function parseTimestamp(raw: string): number {
  // 00:00:01,500 (SRT) or 00:00:01.500 (VTT) or 00:01.500
  const m = raw.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/);
  if (!m) return NaN;
  const hours = m[1] ? Number(m[1]) : 0;
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const millis = Number(m[4].padEnd(3, '0'));
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

/**
 * Parses .srt and .vtt subtitle files into timed cues.
 * Handles WEBVTT headers, cue identifiers and inline tags.
 */
export function parseSubtitles(content: string): Cue[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/^WEBVTT.*\n/, '');
  const blocks = normalized.split(/\n{2,}/);
  const cues: Cue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (lines.length < 2) continue;

    const timeLineIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIndex === -1) continue;

    const [startRaw, endRaw] = lines[timeLineIndex].split('-->');
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = lines
      .slice(timeLineIndex + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '') // strip <i>, <b>, positioning tags
      .trim();
    if (!text) continue;

    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}
