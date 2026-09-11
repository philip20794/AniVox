import type { SubtitleCue } from '../models/subtitle';

const DEFAULT_EVENT_FIELDS = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
const NON_DIALOGUE_NAME_STYLE_TOKENS = new Set([
  'op', 'ed', 'opening', 'ending', 'karaoke', 'song', 'lyric', 'lyrics',
  'schild', 'sign', 'titel', 'title', 'name', 'namen', 'steckbrief',
  'eyecatch', 'credit', 'credits'
]);

export function parseAssTimecode(value: string): number {
  const match = /^\s*(\d+):([0-5]?\d):([0-5]?\d)(?:[.](\d{1,3}))?\s*$/.exec(value);
  if (!match) {
    throw new Error(`Ungueltige ASS-Zeit: ${value}`);
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4] ?? '';
  const milliseconds = fraction.length === 0 ? 0 : Number(fraction.padEnd(3, '0'));

  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds;
}

export function cleanAssDialogueText(value: string): string {
  let text = '';
  let overrideDepth = 0;

  for (const char of value) {
    if (char === '{') {
      overrideDepth += 1;
      continue;
    }

    if (char === '}' && overrideDepth > 0) {
      overrideDepth -= 1;
      continue;
    }

    if (overrideDepth === 0) {
      text += char;
    }
  }

  return text
    .replace(/\\[Nn]/g, ' ')
    .replace(/\\h/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([!?.,:;])/g, '$1')
    .replace(/([!?.,:;])([^\s!?.,:;])/g, '$1 $2')
    .trim();
}

export function hasExplicitAssSpeakerName(cue: Pick<SubtitleCue, 'name' | 'style' | 'text'>): boolean {
  if (!cue.name?.trim() || !cleanAssDialogueText(cue.text)) return false;
  const styleTokens = cue.style.trim().toLowerCase().split(/[^a-z0-9äöüß]+/).filter(Boolean);
  return !styleTokens.some((token) => NON_DIALOGUE_NAME_STYLE_TOKENS.has(token));
}

export function parseAss(content: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let section = '';
  let eventFields = DEFAULT_EVENT_FIELDS;

  for (const line of lines) {
    const trimmed = line.trim();
    const sectionMatch = /^\[([^\]]+)]$/.exec(trimmed);
    if (sectionMatch) {
      section = sectionMatch[1]?.trim().toLowerCase() ?? '';
      continue;
    }

    if (section !== 'events') {
      continue;
    }

    const formatMatch = /^Format\s*:\s*(.+)$/i.exec(trimmed);
    if (formatMatch) {
      eventFields = formatMatch[1]
        ?.split(',')
        .map((field) => field.trim().toLowerCase())
        .filter((field) => field.length > 0) ?? DEFAULT_EVENT_FIELDS;
      continue;
    }

    const dialogueMatch = /^Dialogue\s*:\s*(.*)$/i.exec(line);
    if (!dialogueMatch) {
      continue;
    }

    const cue = parseDialogue(dialogueMatch[1] ?? '', eventFields);
    if (cue) {
      cues.push(cue);
    }
  }

  return cues.sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
}

function parseDialogue(payload: string, fields: readonly string[]): SubtitleCue | undefined {
  const values = splitAssEventValues(payload, fields.length);
  if (!values) {
    return undefined;
  }

  const fieldMap = new Map(fields.map((field, index) => [field, values[index] ?? '']));
  const startRaw = fieldMap.get('start');
  const endRaw = fieldMap.get('end');
  const textRaw = fieldMap.get('text');

  if (!startRaw || !endRaw || textRaw === undefined) {
    return undefined;
  }

  const startMs = parseAssTimecode(startRaw);
  const endMs = parseAssTimecode(endRaw);
  if (endMs <= startMs) {
    return undefined;
  }

  const name = fieldMap.get('name')?.trim();
  return {
    startMs,
    endMs,
    style: fieldMap.get('style')?.trim() || 'Default',
    ...(name ? { name } : {}),
    text: textRaw.trim()
  };
}

function splitAssEventValues(payload: string, fieldCount: number): string[] | undefined {
  if (fieldCount <= 1) {
    return [payload];
  }

  const values: string[] = [];
  let offset = 0;
  for (let index = 0; index < fieldCount - 1; index += 1) {
    const comma = payload.indexOf(',', offset);
    if (comma < 0) {
      return undefined;
    }
    values.push(payload.slice(offset, comma).trim());
    offset = comma + 1;
  }

  values.push(payload.slice(offset));
  return values;
}
