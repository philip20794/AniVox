import { describe, expect, it } from 'vitest';
import { normalizeTtsText } from '../src/shared/utils/ttsTextNormalizer';

describe('TTS text normalization', () => {
  it('converts common German numeric forms while retaining natural text', () => {
    expect(normalizeTtsText('10 Männer')).toBe('zehn Männer');
    expect(normalizeTtsText('1. Platz')).toBe('erster Platz');
    expect(normalizeTtsText('5 %')).toBe('fünf Prozent');
    expect(normalizeTtsText('20 €')).toBe('zwanzig Euro');
    expect(normalizeTtsText('1,5 Liter')).toBe('eins Komma fünf Liter');
  });

  it('preserves surrounding punctuation and wording', () => {
    expect(normalizeTtsText('Nummer 42!')).toBe('Nummer zweiundvierzig!');
  });
});
