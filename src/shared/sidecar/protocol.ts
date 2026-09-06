import type { VoiceClass, VoiceClassResult } from '../models/voice';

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
}

export interface SpeakerResetPayload {
  speakerId?: string;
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
  vadActive: boolean;
  audioBufferMs: number;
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
  };
}

export type ClientMessage =
  | SidecarEnvelope<'ping', Record<string, never>>
  | SidecarEnvelope<'model.status', Record<string, never>>
  | SidecarEnvelope<'model.download', DownloadModelPayload>
  | SidecarEnvelope<'model.load', LoadModelPayload>
  | SidecarEnvelope<'audio.chunk', AudioChunkPayload>
  | SidecarEnvelope<'tts.synthesize', SynthesizePayload>
  | SidecarEnvelope<'tts.stop', Record<string, never>>
  | SidecarEnvelope<'speaker.reset', SpeakerResetPayload>;

export type ServerMessage =
  | SidecarEnvelope<'ready', ReadyPayload>
  | SidecarEnvelope<'pong', Record<string, never>>
  | SidecarEnvelope<'model.status', ModelStatusPayload>
  | SidecarEnvelope<'model.progress', ModelStatusPayload>
  | SidecarEnvelope<'speech.segment', SpeakerDetectedPayload>
  | SidecarEnvelope<'speaker.detected', SpeakerDetectedPayload>
  | SidecarEnvelope<'voice-class.result', VoiceClassPayload>
  | SidecarEnvelope<'audio.metrics', AudioMetricsPayload>
  | SidecarEnvelope<'tts.audio', TtsAudioPayload>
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
