export interface OcrResult {
  rawText: string;
  normalizedText: string;
  confidence: number;
  capturedAt: number;
  debugImageDataUrl?: string | undefined;
}

export interface SubtitleCandidate extends OcrResult {
  similarityToPrevious?: number | undefined;
}

export interface DetectedSubtitle extends OcrResult {
  speakerId?: string | undefined;
  ttsVoiceId: string;
  acceptedAt: number;
  totalLatencyMs?: number | undefined;
}

export type SubtitleSourceMode = 'auto' | 'crunchyroll' | 'ocr';

export interface SubtitleStyleFilterSettings {
  spokenStylePatterns: string[];
  ignoredStylePatterns: string[];
}

export interface SubtitleSourceSettings {
  mode: SubtitleSourceMode;
  crunchyrollStyleFilter: SubtitleStyleFilterSettings;
}

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  style: string;
  name?: string | undefined;
  text: string;
}

export interface SubtitleCueDebugRow {
  key: string;
  startMs: number;
  endMs: number;
  style: string;
  originalText: string;
  cleanedText: string;
  spoken: boolean;
  reason: string;
}

export interface SpeechSegment {
  id: string;
  startMs: number;
  endMs?: number | undefined;
  pcm?: Float32Array | undefined;
  speakerId?: string | undefined;
  confidence?: number | undefined;
}
