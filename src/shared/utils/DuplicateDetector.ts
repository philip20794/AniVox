import type { OcrResult } from '../models/subtitle';
import { normalizeForSimilarity, stringSimilarity } from './stringSimilarity';

export interface DuplicateDetectorState {
  lastDetectedSubtitle?: string;
  lastSpokenSubtitle?: string;
  lastSpokenAt?: number;
}

export interface DuplicateDetectorOptions {
  similarityThreshold: number;
  minimumRepeatIntervalMs: number;
}

export class DuplicateDetector {
  private state: DuplicateDetectorState = {};

  constructor(private readonly options: DuplicateDetectorOptions) {}

  getState(): DuplicateDetectorState {
    return { ...this.state };
  }

  reset(): void {
    this.state = {};
  }

  shouldSpeak(result: OcrResult, now = Date.now()): boolean {
    const normalized = normalizeForSimilarity(result.normalizedText);
    this.state.lastDetectedSubtitle = normalized;

    if (normalized.length === 0) {
      return false;
    }

    if (!this.state.lastSpokenSubtitle || this.state.lastSpokenAt === undefined) {
      return true;
    }

    const similarity = stringSimilarity(normalized, this.state.lastSpokenSubtitle);
    const elapsed = now - this.state.lastSpokenAt;

    if (similarity >= this.options.similarityThreshold && elapsed < this.options.minimumRepeatIntervalMs) {
      return false;
    }

    return true;
  }

  markSpoken(result: OcrResult, now = Date.now()): void {
    this.state.lastSpokenSubtitle = normalizeForSimilarity(result.normalizedText);
    this.state.lastSpokenAt = now;
  }
}

