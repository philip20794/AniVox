import type { SpeechQueueMode, TtsVoice, VoiceClass } from './voice';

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
  captureRegion: CaptureRegion;
  videoSource?: string | undefined;
  audioSource?: string | undefined;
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

export interface AppSettings {
  activeProfileId: string;
  profiles: AnimeProfile[];
  voices: TtsVoice[];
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

export const defaultTtsSettings: TtsSettings = {
  speed: 1.15,
  autoSpeed: true,
  queueMode: 'smart',
  defaultVoiceId: 'de_DE-thorsten-medium',
  maleVoicePool: ['de_DE-thorsten-medium', 'de_DE-karlsson-low'],
  femaleVoicePool: ['de_DE-ramona-low', 'de_DE-kerstin-low', 'de_DE-eva_k-x_low']
};

export const defaultSpeakerSettings: SpeakerSettings = {
  clusteringThreshold: 0.74,
  minimumSegmentMs: 500,
  voiceClassDecisionThreshold: 0.7,
  speakerLookbackMs: 1500,
  speakerLookaheadMs: 300,
  maxSpeakerWaitMs: 300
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
    speakers: [],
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
    }
  };
}
