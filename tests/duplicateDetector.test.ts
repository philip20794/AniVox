import { describe, expect, it } from 'vitest';
import { DuplicateDetector } from '../src/shared/utils/DuplicateDetector';

function subtitle(text: string) {
  return {
    rawText: text,
    normalizedText: text,
    confidence: 0.9,
    capturedAt: 0
  };
}

describe('DuplicateDetector', () => {
  it('blocks near duplicate subtitles during the repeat interval', () => {
    const detector = new DuplicateDetector({
      similarityThreshold: 0.9,
      minimumRepeatIntervalMs: 30_000
    });

    expect(detector.shouldSpeak(subtitle('Hallo!'), 1000)).toBe(true);
    detector.markSpoken(subtitle('Hallo!'), 1000);
    expect(detector.shouldSpeak(subtitle('Hallo !'), 1200)).toBe(false);
    expect(detector.shouldSpeak(subtitle('HalIo!'), 1300)).toBe(false);
  });

  it('allows distinct subtitles', () => {
    const detector = new DuplicateDetector({
      similarityThreshold: 0.9,
      minimumRepeatIntervalMs: 30_000
    });

    detector.markSpoken(subtitle('Hallo!'), 1000);
    expect(detector.shouldSpeak(subtitle('Ich komme sofort.'), 1200)).toBe(true);
  });
});

