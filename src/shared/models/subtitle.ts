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

export interface SpeechSegment {
  id: string;
  startMs: number;
  endMs?: number | undefined;
  pcm?: Float32Array | undefined;
  speakerId?: string | undefined;
  confidence?: number | undefined;
}
