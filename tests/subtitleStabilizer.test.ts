import { describe, expect, it } from 'vitest';
import { SubtitleStabilizer } from '../src/shared/utils/SubtitleStabilizer';

function result(text: string, confidence = 0.8, capturedAt = 0) {
  return {
    rawText: text,
    normalizedText: text,
    confidence,
    capturedAt
  };
}

describe('SubtitleStabilizer', () => {
  it('waits until similar OCR results repeat', () => {
    const stabilizer = new SubtitleStabilizer({
      stabilityWindowMs: 300,
      minimumConfidence: 0.6,
      similarityThreshold: 0.86,
      minimumStableSamples: 2
    });

    expect(stabilizer.push(result('lch werde dich besiegen!'), 1000).accepted).toBe(false);
    const decision = stabilizer.push(result('Ich werde dich besiegen!', 0.91), 1120);
    expect(decision.accepted).toBe(true);
    expect(decision.result?.normalizedText).toBe('Ich werde dich besiegen!');
  });

  it('rejects low-confidence text', () => {
    const stabilizer = new SubtitleStabilizer({
      stabilityWindowMs: 300,
      minimumConfidence: 0.6,
      similarityThreshold: 0.9,
      minimumStableSamples: 2
    });

    const decision = stabilizer.push(result('Unsicher', 0.4), 1000);
    expect(decision.accepted).toBe(false);
    expect(decision.reason).toBe('low-confidence');
  });
});

