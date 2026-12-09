import type { SpeechQueueMode, TtsVoice, VoiceClass } from './voice';
import type { SubtitleSourceSettings } from './subtitle';
import type { OpenAiReasoningEffort, QwenSettings } from './episodePreparation';
import { defaultSubtitleStyleFilterSettings } from '../subtitles/styleFilter';

export interface CaptureRegion {
  displayId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: string;
  label: string;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  workArea: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  scaleFactor: number;
}

export type VideoSourceType = 'screen' | 'window';

export interface VideoSource {
  id: string;
  name: string;
  displayId?: string | undefined;
  type: VideoSourceType;
  thumbnailDataUrl?: string | undefined;
}

export type AudioSourceType = 'process-loopback' | 'system-loopback';

export interface AudioSource {
  id: string;
  name: string;
  type: AudioSourceType;
  executable?: string | undefined;
  pid?: number | undefined;
  fallback: boolean;
  available: boolean;
  reason?: string | undefined;
}

export type OcrPreset = 'original' | 'grayscale' | 'contrast' | 'upscale2x' | 'upscale3x' | 'threshold';

export interface OcrSettings {
  enabled: boolean;
  preset: OcrPreset;
  checksPerSecond: number;
  changeThreshold: number;
  stabilityWindowMs: number;
  minimumConfidence: number;
  duplicateSimilarityThreshold: number;
  debugImage: boolean;
}

export interface TtsSettings {
  speed: number;
  autoSpeed: boolean;
  queueMode: SpeechQueueMode;
  defaultVoiceId: string;
  maleVoicePool: string[];
  femaleVoicePool: string[];
}

export interface SpeakerTimingSettings {
  speakerLookbackMs: number;
  speakerLookaheadMs: number;
  maxSpeakerWaitMs: number;
}

export interface SpeakerSettings extends SpeakerTimingSettings {
  clusteringThreshold: number;
  minimumSegmentMs: number;
  voiceClassDecisionThreshold: number;
  cueSpeakerWindowBeforeMs: number;
  cueSpeakerWindowAfterMs: number;
  cueSpeakerWindowMinimumMs: number;
}

export interface SpeakerCluster {
  id: string;
  name?: string | undefined;
  centroid: number[];
  sampleCount: number;
  voiceClass: VoiceClass;
  voiceClassConfidence: number;
  assignedTtsVoiceId: string;
  manuallyLockedVoiceClass: boolean;
  manuallyLockedTtsVoice: boolean;
  lastSeenAt?: number | undefined;
}

export interface AnimeProfile {
  id: string;
  name: string;
  seriesId?: string | undefined;
  seriesName?: string | undefined;
  captureRegion: CaptureRegion;
  videoSource?: string | undefined;
  audioSource?: string | undefined;
  subtitleSource: SubtitleSourceSettings;
  speakers: SpeakerCluster[];
  ocrSettings: OcrSettings;
  ttsSettings: TtsSettings;
  speakerSettings: SpeakerSettings;
  updatedAt: string;
}

export interface SetupState {
  completed: boolean;
  currentStep: number;
}

export interface AudioDuckingSettings {
  enabled: boolean;
  /** Percentage of each other application's original session volume while AniVox speaks. */
  volumePercent: number;
}

export interface AppSettings {
  activeProfileId: string;
  profiles: AnimeProfile[];
  voices: TtsVoice[];
  /** Global playback offset in milliseconds; negative values start TTS early. */
  ttsTimingOffsetMs: number;
  overlay: {
    visible: boolean;
    editMode: boolean;
    keepFrameVisible: boolean;
  };
  hotkeys: {
    startPause: string;
    toggleFrame: string;
    editRegion: string;
    stopTts: string;
  };
  setup: SetupState;
  audioDucking: AudioDuckingSettings;
  episodePreparation: {
    enabled: boolean;
    aiProvider: 'openai' | 'ki-api';
    openAiModel: string;
    openAiReasoning: OpenAiReasoningEffort;
    dailyTokenLimit: number;
    openAiSafetyReserve: number;
    qwen: QwenSettings;
  };
  dataDir?: string | undefined;
}

export const defaultOcrSettings: OcrSettings = {
  enabled: true,
  preset: 'upscale2x',
  checksPerSecond: 6,
  changeThreshold: 0.035,
  stabilityWindowMs: 260,
  minimumConfidence: 0.6,
  duplicateSimilarityThreshold: 0.92,
  debugImage: false
};

export const defaultAudioDuckingSettings: AudioDuckingSettings = {
  enabled: false,
  volumePercent: 30
};

export function normalizeAudioDuckingVolumePercent(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value)
    ? value
    : defaultAudioDuckingSettings.volumePercent;
  return Math.min(100, Math.max(0, Math.round(numeric)));
}

export const defaultTtsSettings: TtsSettings = {
  speed: 1.15,
  autoSpeed: true,
  queueMode: 'smart',
  defaultVoiceId: 'de_DE-thorsten-medium',
  maleVoicePool: ['de_DE-thorsten-medium', 'de_DE-karlsson-low'],
  femaleVoicePool: ['de_DE-ramona-low', 'de_DE-kerstin-low', 'de_DE-eva_k-x_low']
};

export const TTS_TIMING_OFFSET_MIN_MS = -500;
export const TTS_TIMING_OFFSET_MAX_MS = 500;
export const DEFAULT_TTS_TIMING_OFFSET_MS = -150;

export function normalizeTtsTimingOffsetMs(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_TTS_TIMING_OFFSET_MS;
  return Math.min(TTS_TIMING_OFFSET_MAX_MS, Math.max(TTS_TIMING_OFFSET_MIN_MS, Math.round(numeric)));
}

export const defaultSpeakerSettings: SpeakerSettings = {
  clusteringThreshold: 0.74,
  minimumSegmentMs: 500,
  voiceClassDecisionThreshold: 0.7,
  speakerLookbackMs: 1500,
  speakerLookaheadMs: 300,
  maxSpeakerWaitMs: 300,
  cueSpeakerWindowBeforeMs: 700,
  cueSpeakerWindowAfterMs: 500,
  cueSpeakerWindowMinimumMs: 300
};

export const defaultSubtitleSourceSettings: SubtitleSourceSettings = {
  mode: 'auto',
  crunchyrollStyleFilter: {
    spokenStylePatterns: [...defaultSubtitleStyleFilterSettings.spokenStylePatterns],
    ignoredStylePatterns: [...defaultSubtitleStyleFilterSettings.ignoredStylePatterns]
  }
};

export function createDefaultProfile(): AnimeProfile {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name: 'Default',
    captureRegion: {
      displayId: 'primary',
      x: 120,
      y: 720,
      width: 960,
      height: 220
    },
    audioSource: 'system-loopback',
    speakers: [],
    subtitleSource: {
      mode: defaultSubtitleSourceSettings.mode,
      crunchyrollStyleFilter: {
        spokenStylePatterns: [...defaultSubtitleSourceSettings.crunchyrollStyleFilter.spokenStylePatterns],
        ignoredStylePatterns: [...defaultSubtitleSourceSettings.crunchyrollStyleFilter.ignoredStylePatterns]
      }
    },
    ocrSettings: { ...defaultOcrSettings },
    ttsSettings: { ...defaultTtsSettings },
    speakerSettings: { ...defaultSpeakerSettings },
    updatedAt: now
  };
}

export function createDefaultSettings(): AppSettings {
  const profile = createDefaultProfile();
  return {
    activeProfileId: profile.id,
    profiles: [profile],
    voices: [],
    ttsTimingOffsetMs: DEFAULT_TTS_TIMING_OFFSET_MS,
    overlay: {
      visible: true,
      editMode: false,
      keepFrameVisible: true
    },
    hotkeys: {
      startPause: 'CommandOrControl+Alt+S',
      toggleFrame: 'CommandOrControl+Alt+B',
      editRegion: 'CommandOrControl+Alt+E',
      stopTts: 'CommandOrControl+Alt+X'
    },
    setup: {
      completed: false,
      currentStep: 1
    },
    audioDucking: { ...defaultAudioDuckingSettings },
    episodePreparation: {
      enabled: false,
      aiProvider: 'openai',
      openAiModel: 'gpt-5.6-luna',
      openAiReasoning: 'medium',
      dailyTokenLimit: 2_500_000,
      openAiSafetyReserve: 100_000,
      qwen: {
        enabled: true,
        voiceDesignModel: 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign',
        voiceCloneModel: 'Qwen/Qwen3-TTS-12Hz-1.7B-Base',
        modelRevision: null,
        device: 'auto',
        dtype: 'auto',
        cpuOffload: false
      }
    }
  };
}
