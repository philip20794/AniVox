import { describe, expect, it } from 'vitest';
import { SubtitleTextNormalizer } from '../src/shared/utils/SubtitleTextNormalizer';

describe('SubtitleTextNormalizer', () => {
  const normalizer = new SubtitleTextNormalizer();

  it('reduces long emotional letter runs conservatively', () => {
    expect(normalizer.normalizeSync('Neeeeeeeein!')).toBe('Nein!');
    expect(normalizer.normalizeSync('Aaaaaaah!')).toBe('Ah!');
  });

  it('removes simple stutter prefixes without damaging real hyphenated words', () => {
    expect(normalizer.normalizeSync('W-w-was?')).toBe('Was?');
    expect(normalizer.normalizeSync('H-Hey!')).toBe('Hey!');
    expect(normalizer.normalizeSync('E-Mail von Jean-Luc nach Nord-Ost')).toBe('E-Mail von Jean-Luc nach Nord-Ost');
  });

  it('keeps intentional ellipses and normalizes noisy punctuation', () => {
    expect(normalizer.normalizeSync('Ich... ich weiß es nicht.')).toBe('Ich... ich weiß es nicht.');
    expect(normalizer.normalizeSync('Hallo !!  Was ??')).toBe('Hallo! Was?');
  });

  it('keeps raw destructive OCR fixes narrow', () => {
    expect(normalizer.normalizeSync('lch werde dich besiegen!')).toBe('Ich werde dich besiegen!');
    expect(normalizer.normalizeSync('HalIo!')).toBe('Hallo!');
  });
});

