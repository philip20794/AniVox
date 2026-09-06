export interface TimedSpeakerSegment {
  id: string;
  speakerId: string;
  startMs: number;
  endMs?: number;
  confidence: number;
}

export interface SpeakerMatchOptions {
  speakerLookbackMs: number;
  speakerLookaheadMs: number;
}

export interface SpeakerMatchResult {
  speakerId?: string;
  segment?: TimedSpeakerSegment;
  confidence: number;
  reason: 'active' | 'lookback' | 'lookahead' | 'none';
}

export class SpeakerMatcher {
  constructor(private readonly options: SpeakerMatchOptions) {}

  match(subtitleDetectedAtMs: number, segments: readonly TimedSpeakerSegment[]): SpeakerMatchResult {
    const active = this.pickBest(
      segments.filter(
        (segment) => segment.startMs <= subtitleDetectedAtMs && (segment.endMs === undefined || segment.endMs >= subtitleDetectedAtMs)
      )
    );

    if (active) {
      return {
        speakerId: active.speakerId,
        segment: active,
        confidence: active.confidence,
        reason: 'active'
      };
    }

    const lookback = this.pickBest(
      segments.filter((segment) => {
        if (segment.endMs === undefined) {
          return false;
        }

        return subtitleDetectedAtMs - segment.endMs >= 0 && subtitleDetectedAtMs - segment.endMs <= this.options.speakerLookbackMs;
      })
    );

    if (lookback) {
      return {
        speakerId: lookback.speakerId,
        segment: lookback,
        confidence: lookback.confidence,
        reason: 'lookback'
      };
    }

    const lookahead = this.pickBest(
      segments.filter(
        (segment) =>
          segment.startMs > subtitleDetectedAtMs &&
          segment.startMs - subtitleDetectedAtMs <= this.options.speakerLookaheadMs
      )
    );

    if (lookahead) {
      return {
        speakerId: lookahead.speakerId,
        segment: lookahead,
        confidence: lookahead.confidence,
        reason: 'lookahead'
      };
    }

    return {
      confidence: 0,
      reason: 'none'
    };
  }

  private pickBest(segments: readonly TimedSpeakerSegment[]): TimedSpeakerSegment | undefined {
    const sorted = [...segments].sort((left, right) => {
      const leftDuration = (left.endMs ?? Date.now()) - left.startMs;
      const rightDuration = (right.endMs ?? Date.now()) - right.startMs;

      if (rightDuration !== leftDuration) {
        return rightDuration - leftDuration;
      }

      return right.confidence - left.confidence;
    });

    return sorted[0];
  }
}

