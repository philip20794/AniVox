import { describe, expect, it } from 'vitest';
import { SpeakerMatcher } from '../src/shared/utils/SpeakerMatcher';

describe('SpeakerMatcher', () => {
  const matcher = new SpeakerMatcher({
    speakerLookbackMs: 1500,
    speakerLookaheadMs: 300
  });

  it('uses the active speaker first', () => {
    const result = matcher.match(2000, [
      { id: 'seg-1', speakerId: 'speaker-1', startMs: 1500, endMs: 2500, confidence: 0.9 }
    ]);

    expect(result.speakerId).toBe('speaker-1');
    expect(result.reason).toBe('active');
  });

  it('falls back to a recent previous speaker', () => {
    const result = matcher.match(3000, [
      { id: 'seg-1', speakerId: 'speaker-2', startMs: 1000, endMs: 2200, confidence: 0.8 }
    ]);

    expect(result.speakerId).toBe('speaker-2');
    expect(result.reason).toBe('lookback');
  });
});

