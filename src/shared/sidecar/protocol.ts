import type { VoiceClass, VoiceClassResult } from '../models/voice';
import type { PreparedAudioPayload, PrepareVoicePayload, PrerenderLinePayload } from '../models/episodePreparation';
import type { CharacterAnalysis } from '../models/episodePreparation';

export const SIDECAR_PROTOCOL_VERSION = 1;

export interface SidecarEnvelope<TType extends string, TPayload> {
  version: number;
  id?: string | undefined;
  type: TType;
  payload: TPayload;
}

export interface AudioChunkPayload {
  sourceId: string;
  sampleRate: number;
  channels: number;
  startedAtMs: number;
  samplesBase64: string;
}

export interface SynthesizePayload {
  text: string;
  voiceId: string;
  speed: number;
  queueMode: 'interrupt' | 'finish' | 'smart';
  engine?: 'piper' | 'supertonic';
  speakerId?: string | null;
  character?: CharacterAnalysis | null;
  supertonicVoiceId?: string;
  /** Real-time subtitle audio is preferred over background Supertonic cache work. */
  priority?: 'realtime' | 'preload';
  /** Bounded time to wait for the shared Supertonic runtime before Piper is used. */
  runtimeWaitMs?: number;
  /** Bounded end-to-end Supertonic generation time before Piper is used. */
  realtimeTimeoutMs?: number;
}

export interface SpeakerResetPayload {
  speakerId?: string;
}

export interface IdentifySpeakerWindowPayload {
  targetMs: number;
  windowBeforeMs: number;
  windowAfterMs: number;
  minimumSamplesMs: number;
}

export interface LoadModelPayload {
  modelIds: string[];
}

export interface DownloadModelPayload {
  modelId: string;
}

export interface TtsAudioPayload {
  requestId: string;
  voiceId: string;
  wavBase64: string;
  sampleRate: number;
  durationMs: number;
  generationMs: number;
  engine: 'qwen' | 'supertonic' | 'piper';
  fallbackReason?: string | undefined;
}

export interface TtsPlaybackStartedPayload {
  requestId: string;
  voiceId: string;
  startedAtMs: number;
}

export interface TtsPlaybackEndedPayload {
  requestId: string;
  voiceId: string;
  startedAtMs?: number | undefined;
  endedAtMs: number;
}

export interface AudioDuckingConfigPayload {
  enabled: boolean;
  volumePercent: number;
}

export interface SidecarErrorPayload {
  message: string;
  code?: string | undefined;
  recoverable: boolean;
}

export interface ModelStatusItem {
  id: string;
  name: string;
  kind: 'piper' | 'vad' | 'speaker' | 'voice-classifier';
  installed: boolean;
  downloading: boolean;
  bytesDownloaded?: number | undefined;
  bytesTotal?: number | undefined;
  license?: string | undefined;
  path?: string | undefined;
}

export interface ModelStatusPayload {
  models: ModelStatusItem[];
}

export interface SpeakerDetectedPayload {
  speakerId: string;
  startedAtMs: number;
  endedAtMs?: number | undefined;
  similarity?: number | undefined;
  embedding?: number[] | undefined;
}

export interface VoiceClassPayload {
  speakerId: string;
  result: VoiceClassResult;
  aggregatedClass: VoiceClass;
  aggregatedConfidence: number;
}

export interface AudioMetricsPayload {
  sourceId?: string | undefined;
  inputSampleRate: number;
  inputChannels: number;
  inputSamplesPerSecond: number;
  vadActive: boolean;
  audioBufferMs: number;
  rms: number;
  peak: number;
  lastSpeechSegmentStartedAtMs?: number | undefined;
  lastSpeechSegmentEndedAtMs?: number | undefined;
  lastSpeechSegmentExcluded: boolean;
  embeddingCreated: boolean;
  embeddingDimension: number;
  postResampleSampleRate: number;
  postResampleRms: number;
  postResamplePeak: number;
  vadChunksProcessed: number;
  vadPendingSamples: number;
  vadLastDecision?: boolean | undefined;
  vadLastProbability?: number | undefined;
  vadThreshold?: number | undefined;
  vadLastChunkRms: number;
  vadLastChunkPeak: number;
  vadLastError?: string | undefined;
  selfTtsExclusionActive: boolean;
  receivedAtMs: number;
}

export interface ReadyPayload {
  status: 'ready';
  pid: number;
  modelRoot: string;
  capabilities: {
    vad: boolean;
    speakerRecognition: boolean;
    voiceClass: boolean;
    piper: boolean;
    supertonic: boolean;
    qwen: boolean;
    audioDucking: boolean;
  };
  audioDuckingError?: string | null | undefined;
}

export interface QwenVoicePreparedPayload {
  characterId: string;
  prepared: boolean;
  fromCache: boolean;
  generationMs: number;
  error?: string | undefined;
}

export interface QwenPrerenderBatchPayload {
  items: PrerenderLinePayload[];
}

export interface QwenPrerenderBatchResult {
  items: PreparedAudioPayload[];
  /** Effective batch size selected by the sidecar after any safe downshift. */
  batchSize: number;
  automatic: true;
  device: 'cuda' | 'cpu';
}

export type ClientMessage =
  | SidecarEnvelope<'ping', Record<string, never>>
  | SidecarEnvelope<'model.status', Record<string, never>>
  | SidecarEnvelope<'model.download', DownloadModelPayload>
  | SidecarEnvelope<'model.load', LoadModelPayload>
  | SidecarEnvelope<'audio.chunk', AudioChunkPayload>
  | SidecarEnvelope<'tts.synthesize', SynthesizePayload>
  | SidecarEnvelope<'qwen.prepare-voice', PrepareVoicePayload>
  | SidecarEnvelope<'qwen.release-voice-design', Record<string, never>>
  | SidecarEnvelope<'tts.prerender', PrerenderLinePayload>
  | SidecarEnvelope<'tts.prerender-batch', QwenPrerenderBatchPayload>
  | SidecarEnvelope<'tts.prerender-supertonic', PrerenderLinePayload>
  | SidecarEnvelope<'tts.stop', Record<string, never>>
  | SidecarEnvelope<'audio.ducking-config', AudioDuckingConfigPayload>
  | SidecarEnvelope<'ttsPlaybackStarted', TtsPlaybackStartedPayload>
  | SidecarEnvelope<'ttsPlaybackEnded', TtsPlaybackEndedPayload>
  | SidecarEnvelope<'speaker.identify-window', IdentifySpeakerWindowPayload>
  | SidecarEnvelope<'speaker.reset', SpeakerResetPayload>;

export type ServerMessage =
  | SidecarEnvelope<'ready', ReadyPayload>
  | SidecarEnvelope<'pong', Record<string, never>>
  | SidecarEnvelope<'model.status', ModelStatusPayload>
  | SidecarEnvelope<'model.progress', ModelStatusPayload>
  | SidecarEnvelope<'speech.segment', SpeakerDetectedPayload>
  | SidecarEnvelope<'speaker.detected', SpeakerDetectedPayload>
  | SidecarEnvelope<'speaker.identified', SpeakerDetectedPayload>
  | SidecarEnvelope<'voice-class.result', VoiceClassPayload>
  | SidecarEnvelope<'audio.metrics', AudioMetricsPayload>
  | SidecarEnvelope<'tts.audio', TtsAudioPayload>
  | SidecarEnvelope<'qwen.voice-prepared', QwenVoicePreparedPayload>
  | SidecarEnvelope<'qwen.voice-design-released', { released: boolean }>
  | SidecarEnvelope<'tts.prepared', PreparedAudioPayload & { fallbackReason?: string | undefined }>
  | SidecarEnvelope<'tts.prepared-batch', QwenPrerenderBatchResult>
  | SidecarEnvelope<'tts.prepared-supertonic', PreparedAudioPayload>
  | SidecarEnvelope<'tts.stopped', Record<string, never>>
  | SidecarEnvelope<'error', SidecarErrorPayload>;

export function createClientMessage<T extends ClientMessage['type']>(
  type: T,
  payload: Extract<ClientMessage, { type: T }>['payload'],
  id = crypto.randomUUID()
): Extract<ClientMessage, { type: T }> {
  return {
    version: SIDECAR_PROTOCOL_VERSION,
    id,
    type,
    payload
  } as Extract<ClientMessage, { type: T }>;
}
