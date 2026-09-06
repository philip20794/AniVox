import type { OcrResult } from '../models/subtitle';
import { stringSimilarity } from './stringSimilarity';

export interface SubtitleStabilizerOptions {
  stabilityWindowMs: number;
  minimumConfidence: number;
  similarityThreshold: number;
  minimumStableSamples: number;
}

export interface StabilizerDecision {
  accepted: boolean;
  result?: OcrResult;
  reason: 'empty' | 'low-confidence' | 'waiting' | 'stable' | 'window-expired';
  bestText?: string;
}

interface BufferedCandidate extends OcrResult {
  receivedAt: number;
}

export class SubtitleStabilizer {
  private candidates: BufferedCandidate[] = [];

  constructor(private readonly options: SubtitleStabilizerOptions) {}

  reset(): void {
    this.candidates = [];
  }

  push(result: OcrResult, now = Date.now()): StabilizerDecision {
    if (result.normalizedText.trim().length === 0) {
      return { accepted: false, reason: 'empty' };
    }

    if (result.confidence < this.options.minimumConfidence) {
      return { accepted: false, reason: 'low-confidence', bestText: result.normalizedText };
    }

    this.candidates.push({ ...result, receivedAt: now });
    this.candidates = this.candidates.filter(
      (candidate) => now - candidate.receivedAt <= this.options.stabilityWindowMs
    );

    const bestGroup = this.findBestGroup();

    if (bestGroup.length >= this.options.minimumStableSamples) {
      const accepted = this.pickBestCandidate(bestGroup);
      this.reset();
      return { accepted: true, result: accepted, reason: 'stable', bestText: accepted.normalizedText };
    }

    const oldest = this.candidates[0];
    if (oldest && now - oldest.receivedAt >= this.options.stabilityWindowMs) {
      const accepted = this.pickBestCandidate(bestGroup.length > 0 ? bestGroup : this.candidates);
      this.reset();
      return { accepted: true, result: accepted, reason: 'window-expired', bestText: accepted.normalizedText };
    }

    return { accepted: false, reason: 'waiting', bestText: bestGroup[0]?.normalizedText ?? result.normalizedText };
  }

  private findBestGroup(): BufferedCandidate[] {
    let bestGroup: BufferedCandidate[] = [];

    for (const candidate of this.candidates) {
      const group = this.candidates.filter(
        (other) => stringSimilarity(candidate.normalizedText, other.normalizedText) >= this.options.similarityThreshold
      );

      if (group.length > bestGroup.length) {
        bestGroup = group;
      }
    }

    return bestGroup;
  }

  private pickBestCandidate(candidates: readonly BufferedCandidate[]): OcrResult {
    const sorted = [...candidates].sort((left, right) => {
      if (right.confidence !== left.confidence) {
        return right.confidence - left.confidence;
      }

      return right.normalizedText.length - left.normalizedText.length;
    });

    const first = sorted[0];
    if (!first) {
      throw new Error('No subtitle candidates available');
    }

    return {
      rawText: first.rawText,
      normalizedText: first.normalizedText,
      confidence: first.confidence,
      capturedAt: first.capturedAt,
      debugImageDataUrl: first.debugImageDataUrl
    };
  }
}

