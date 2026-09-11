import type { SubtitleCue, SubtitleCueDebugRow, SubtitleStyleFilterSettings } from '../models/subtitle';
import { cleanAssDialogueText } from './assParser';

export const defaultSubtitleStyleFilterSettings: SubtitleStyleFilterSettings = {
  spokenStylePatterns: [
    'Default',
    'Dialogue',
    '*Dialog*',
    'Internal',
    // Crunchyroll ASS files commonly use TopCenter/BottomCenter.  The
    // wildcard also covers the other standard alignment variants.
    'Top*',
    'Bottom*',
    'Overlap',
    'Flashback',
    'Narrator',
    'Flashback - Internal',
    '*Spoken*',
    '*Voice*'
  ],
  ignoredStylePatterns: [
    'OP_*',
    'ED_*',
    '*Schild*',
    '*Titel*',
    '*Naechste*',
    '*Nächste*',
    '*Namen*',
    '*Steckbrief*',
    'Opening',
    'Ending',
    '*Credits*',
    '*Sign*',
    '*Signs*',
    '*Screen*',
    '*Caption*',
    '*Text*',
    '*Insert*',
    '*Logo*'
  ]
};

export interface SubtitleStyleDecision {
  spoken: boolean;
  cleanedText: string;
  reason: string;
}

export function evaluateSubtitleCueStyle(
  cue: SubtitleCue,
  settings: SubtitleStyleFilterSettings = defaultSubtitleStyleFilterSettings
): SubtitleStyleDecision {
  const cleanedText = cleanAssDialogueText(cue.text);
  if (cleanedText.length === 0) {
    return {
      spoken: false,
      cleanedText,
      reason: 'leer'
    };
  }

  const ignored = firstMatchingPattern(cue.style, settings.ignoredStylePatterns);
  if (ignored) {
    return {
      spoken: false,
      cleanedText,
      reason: `ignorierter Style: ${ignored}`
    };
  }

  const spoken = firstMatchingPattern(cue.style, settings.spokenStylePatterns);
  if (spoken) {
    return {
      spoken: true,
      cleanedText,
      reason: `Dialog-Style: ${spoken}`
    };
  }

  return {
    spoken: false,
    cleanedText,
    reason: 'unbekannter Nicht-Dialog-Style'
  };
}

export function createSubtitleCueDebugRow(
  cue: SubtitleCue,
  cueIndex: number,
  settings: SubtitleStyleFilterSettings = defaultSubtitleStyleFilterSettings
): SubtitleCueDebugRow {
  const decision = evaluateSubtitleCueStyle(cue, settings);
  return {
    key: `${cueIndex}:${cue.startMs}:${cue.endMs}`,
    startMs: cue.startMs,
    endMs: cue.endMs,
    style: cue.style,
    originalText: cue.text,
    cleanedText: decision.cleanedText,
    spoken: decision.spoken,
    reason: decision.reason
  };
}

function firstMatchingPattern(style: string, patterns: readonly string[]): string | undefined {
  return patterns.find((pattern) => matchesStylePattern(style, pattern));
}

export function matchesStylePattern(style: string, pattern: string): boolean {
  const normalizedStyle = normalizeStyle(style);
  const normalizedPattern = normalizeStyle(pattern);

  if (!normalizedPattern.includes('*')) {
    return normalizedStyle === normalizedPattern;
  }

  const escaped = normalizedPattern
    .split('*')
    .map((part) => escapeRegExp(part))
    .join('.*');
  return new RegExp(`^${escaped}$`, 'u').test(normalizedStyle);
}

function normalizeStyle(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('de-DE')
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
