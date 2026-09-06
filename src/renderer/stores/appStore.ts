import { defineStore } from 'pinia';
import type { RuntimeStatus } from '@shared/ipc/channels';
import type { AnimeProfile, AppSettings, AudioSource, DisplayInfo, VideoSource } from '@shared/models/profile';
import { createDefaultProfile, createDefaultSettings } from '@shared/models/profile';
import type { DetectedSubtitle, OcrResult } from '@shared/models/subtitle';
import type { ModelStatusItem } from '@shared/sidecar/protocol';
import type { TtsVoice, VoiceClass } from '@shared/models/voice';
import { DuplicateDetector } from '@shared/utils/DuplicateDetector';
import { SpeakerClusterUpdater } from '@shared/utils/SpeakerClusterUpdater';
import { SpeakerMatcher, type TimedSpeakerSegment } from '@shared/utils/SpeakerMatcher';
import { SubtitleStabilizer } from '@shared/utils/SubtitleStabilizer';
import { SubtitleTextNormalizer } from '@shared/utils/SubtitleTextNormalizer';
import { VoiceAllocator } from '@shared/utils/VoiceAllocator';
import { OcrEngine } from '../services/ocrEngine';
import { ScreenCaptureService, type CaptureMetrics } from '../services/screenCaptureService';
import { SidecarClient } from '../services/sidecarClient';
import { SystemAudioCaptureService } from '../services/systemAudioCaptureService';

interface DebugMetrics {
  captureFps: number;
  ocrRunsPerSecond: number;
  ocrLatencyMs: number;
  changeScore: number;
  vadActive: boolean;
  audioBufferMs: number;
  currentSpeakerSimilarity: number;
  voiceClass: VoiceClass;
  voiceClassConfidence: number;
  ttsGenerationMs: number;
  ttsQueueLength: number;
  totalLatencyMs: number;
}

interface AppStoreState {
  initialized: boolean;
  running: boolean;
  paused: boolean;
  settings: AppSettings;
  runtimeStatus: RuntimeStatus;
  videoSources: VideoSource[];
  audioSources: AudioSource[];
  displays: DisplayInfo[];
  rawSubtitle: string;
  normalizedSubtitle: string;
  ocrConfidence: number;
  debugImageDataUrl: string | undefined;
  detectedSubtitles: DetectedSubtitle[];
  timedSpeakerSegments: TimedSpeakerSegment[];
  modelStatus: ModelStatusItem[];
  debug: DebugMetrics;
  sidecarConnected: boolean;
  lastError: string | undefined;
}

const normalizer = new SubtitleTextNormalizer();
let ocrEngine: OcrEngine | undefined;
let captureService: ScreenCaptureService | undefined;
let systemAudioCaptureService: SystemAudioCaptureService | undefined;
let sidecarClient: SidecarClient | undefined;
let stabilizer: SubtitleStabilizer | undefined;
let duplicateDetector: DuplicateDetector | undefined;
let saveRegionTimer: number | undefined;
let sidecarSpeakerMap = new Map<string, string>();

function activeProfileFrom(settings: AppSettings): AnimeProfile {
  const profile = settings.profiles.find((candidate) => candidate.id === settings.activeProfileId) ?? settings.profiles[0];
  if (!profile) {
    throw new Error('Kein Profil verfügbar.');
  }
  return profile;
}

function replaceActiveProfile(settings: AppSettings, profile: AnimeProfile): AppSettings {
  return {
    ...settings,
    activeProfileId: profile.id,
    profiles: settings.profiles.map((candidate) => (candidate.id === profile.id ? profile : candidate))
  };
}

function emptyRuntimeStatus(): RuntimeStatus {
  return {
    active: false,
    paused: false,
    ocrReady: false,
    audioReady: false,
    ttsReady: false
  };
}

export const useAppStore = defineStore('app', {
  state: (): AppStoreState => ({
    initialized: false,
    running: false,
    paused: false,
    settings: createDefaultSettings(),
    runtimeStatus: emptyRuntimeStatus(),
    videoSources: [],
    audioSources: [],
    displays: [],
    rawSubtitle: '',
    normalizedSubtitle: '',
    ocrConfidence: 0,
    debugImageDataUrl: undefined,
    detectedSubtitles: [],
    timedSpeakerSegments: [],
    modelStatus: [],
    debug: {
      captureFps: 0,
      ocrRunsPerSecond: 0,
      ocrLatencyMs: 0,
      changeScore: 0,
      vadActive: false,
      audioBufferMs: 0,
      currentSpeakerSimilarity: 0,
      voiceClass: 'unknown',
      voiceClassConfidence: 0,
      ttsGenerationMs: 0,
      ttsQueueLength: 0,
      totalLatencyMs: 0
    },
    sidecarConnected: false,
    lastError: undefined
  }),
  getters: {
    activeProfile(state): AnimeProfile {
      return activeProfileFrom(state.settings);
    },
    currentSpeaker(state): string {
      return state.runtimeStatus.currentSpeakerId ?? 'unbekannt';
    },
    currentVoice(state): string {
      const id = state.runtimeStatus.currentVoiceId;
      return state.settings.voices.find((voice) => voice.id === id)?.name ?? id ?? 'Default';
    }
  },
  actions: {
    async initialize(): Promise<void> {
      if (this.initialized) {
        return;
      }

      this.settings = await window.anivox.invoke('settings:load');
      this.videoSources = await window.anivox.invoke('sources:list-video');
      this.audioSources = await window.anivox.invoke('sources:list-audio');
      this.displays = await window.anivox.invoke('display:list');
      this.registerIpcListeners();
      this.resetRuntimeServices();
      this.runtimeStatus = {
        ...(await window.anivox.invoke('sidecar:ensure')),
        ocrReady: true
      };
      if (this.runtimeStatus.sidecarPort) {
        try {
          await this.connectSidecar(this.runtimeStatus.sidecarPort);
        } catch (error) {
          this.lastError = error instanceof Error ? error.message : String(error);
        }
      }
      this.initialized = true;
    },

    registerIpcListeners(): void {
      window.anivox.on('runtime:status', (status) => {
        this.runtimeStatus = status;
      });
      window.anivox.on('overlay:state', (state) => {
        const profile = {
          ...this.activeProfile,
          captureRegion: state.region,
          updatedAt: new Date().toISOString()
        };
        this.settings = {
          ...replaceActiveProfile(this.settings, profile),
          overlay: {
            visible: state.visible,
            editMode: state.editMode,
            keepFrameVisible: state.keepFrameVisible
          }
        };
        if (saveRegionTimer !== undefined) {
          window.clearTimeout(saveRegionTimer);
        }
        saveRegionTimer = window.setTimeout(() => {
          void this.saveSettings();
        }, 350);
      });
      window.anivox.on('hotkey:start-pause', () => {
        if (this.running && !this.paused) {
          void this.pause();
        } else {
          void this.start();
        }
      });
      window.anivox.on('hotkey:toggle-frame', () => {
        void this.toggleFrame();
      });
      window.anivox.on('hotkey:edit-region', () => {
        void this.editRegion();
      });
      window.anivox.on('hotkey:stop-tts', () => {
        void this.stopTts();
      });
      window.anivox.on('audio-capture:status', (status) => {
        if (status.error) {
          this.lastError = status.error;
        }
      });
    },

    resetRuntimeServices(): void {
      const profile = this.activeProfile;
      sidecarSpeakerMap = new Map();
      this.timedSpeakerSegments = [];
      stabilizer = new SubtitleStabilizer({
        stabilityWindowMs: profile.ocrSettings.stabilityWindowMs,
        minimumConfidence: profile.ocrSettings.minimumConfidence,
        similarityThreshold: 0.86,
        minimumStableSamples: 2
      });
      duplicateDetector = new DuplicateDetector({
        similarityThreshold: profile.ocrSettings.duplicateSimilarityThreshold,
        minimumRepeatIntervalMs: 45_000
      });
      ocrEngine = new OcrEngine(profile.ocrSettings, normalizer);
      captureService = new ScreenCaptureService({
        getProfile: () => this.activeProfile,
        getVideoSources: () => this.videoSources,
        getDisplays: () => this.displays,
        getOcrEngine: () => {
          if (!ocrEngine) {
            throw new Error('OCR-Engine nicht initialisiert.');
          }
          return ocrEngine;
        },
        onMetrics: (metrics) => this.updateCaptureMetrics(metrics),
        onOcrResult: (result) => {
          void this.handleOcrResult(result);
        },
        onError: (error) => {
          this.lastError = error.message;
        }
      });
      systemAudioCaptureService = new SystemAudioCaptureService(
        () => sidecarClient,
        () => this.videoSources.find((source) => source.id === this.activeProfile.videoSource) ?? this.videoSources[0],
        (error) => {
          this.lastError = error.message;
        }
      );
    },

    async refreshSources(): Promise<void> {
      this.videoSources = await window.anivox.invoke('sources:list-video');
      this.audioSources = await window.anivox.invoke('sources:list-audio');
      this.displays = await window.anivox.invoke('display:list');
    },

    async start(): Promise<void> {
      try {
        const status = await window.anivox.invoke('sidecar:ensure');
        this.runtimeStatus = {
          ...status,
          ocrReady: true
        };
        if (!status.sidecarPort) {
          this.lastError = status.lastError ?? 'Python-Sidecar ist nicht erreichbar.';
          return;
        }

        await this.connectSidecar(status.sidecarPort);
        await captureService?.start();
        await this.startAudioCapture(status.sidecarPort);

        this.running = true;
        this.paused = false;
        this.runtimeStatus = {
          ...this.runtimeStatus,
          active: true,
          paused: false
        };
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        await captureService?.stop();
        await systemAudioCaptureService?.stop();
        await window.anivox.invoke('audio-capture:stop');
        this.running = false;
        this.paused = false;
      }
    },

    async pause(): Promise<void> {
      await captureService?.pause();
      this.paused = true;
      this.runtimeStatus = {
        ...this.runtimeStatus,
        paused: true
      };
    },

    async stop(): Promise<void> {
      await captureService?.stop();
      await systemAudioCaptureService?.stop();
      await window.anivox.invoke('audio-capture:stop');
      await this.stopTts();
      this.running = false;
      this.paused = false;
      this.runtimeStatus = {
        ...this.runtimeStatus,
        active: false,
        paused: false
      };
      stabilizer?.reset();
      duplicateDetector?.reset();
    },

    async connectSidecar(port: number): Promise<void> {
      if (sidecarClient?.port === port && sidecarClient.connected) {
        return;
      }

      sidecarClient?.close();
      const isCurrentClient = () => sidecarClient === client;
      const client = new SidecarClient(port, {
        onConnected: () => {
          if (!isCurrentClient()) {
            return;
          }
          this.sidecarConnected = true;
        },
        onDisconnected: () => {
          if (!isCurrentClient()) {
            return;
          }
          this.sidecarConnected = false;
        },
        onTtsAudio: (payload) => {
          if (!isCurrentClient()) {
            return;
          }
          this.debug.ttsGenerationMs = payload.generationMs;
        },
        onSpeakerDetected: (payload) => {
          if (!isCurrentClient()) {
            return;
          }
          this.debug.currentSpeakerSimilarity = payload.similarity ?? 0;
          const stableSpeakerId = this.applySpeakerDetection(payload.speakerId, payload.embedding, payload.similarity);
          if (payload.endedAtMs) {
            this.timedSpeakerSegments.push({
              id: `${stableSpeakerId ?? payload.speakerId}-${payload.startedAtMs}`,
              speakerId: stableSpeakerId ?? payload.speakerId,
              startMs: payload.startedAtMs,
              endMs: payload.endedAtMs,
              confidence: payload.similarity ?? 0.75
            });
            this.timedSpeakerSegments = this.timedSpeakerSegments.slice(-100);
          }
          this.runtimeStatus.currentSpeakerId = stableSpeakerId ?? payload.speakerId;
        },
        onVoiceClass: (payload) => {
          if (!isCurrentClient()) {
            return;
          }
          this.debug.voiceClass = payload.aggregatedClass;
          this.debug.voiceClassConfidence = payload.aggregatedConfidence;
          this.applyVoiceClass(payload.speakerId, payload.aggregatedClass, payload.aggregatedConfidence);
        },
        onAudioMetrics: (payload) => {
          if (!isCurrentClient()) {
            return;
          }
          this.debug.vadActive = payload.vadActive;
          this.debug.audioBufferMs = payload.audioBufferMs;
        },
        onTtsQueueLength: (length) => {
          if (!isCurrentClient()) {
            return;
          }
          this.debug.ttsQueueLength = length;
        },
        onModelStatus: (payload) => {
          if (!isCurrentClient()) {
            return;
          }
          this.modelStatus = payload.models;
          const hasPiperVoice = payload.models.some((model) => model.kind === 'piper' && model.installed);
          const hasVad = payload.models.some((model) => model.kind === 'vad' && model.installed);
          const hasSpeaker = payload.models.some((model) => model.kind === 'speaker' && model.installed);
          this.runtimeStatus = {
            ...this.runtimeStatus,
            ttsReady: hasPiperVoice,
            audioReady: hasVad && hasSpeaker
          };
          this.settings.voices = this.settings.voices.map((voice) => {
            const item = payload.models.find((model) => model.id === voice.id);
            return item
              ? {
                  ...voice,
                  installed: item.installed,
                  modelPath: item.path
                }
              : voice;
          });
        },
        onError: (message) => {
          if (!isCurrentClient()) {
            return;
          }
          this.lastError = message;
        }
      });
      sidecarClient = client;
      await client.connect();
      client.requestModelStatus();
    },

    async handleOcrResult(result: OcrResult): Promise<void> {
      this.rawSubtitle = result.rawText;
      this.normalizedSubtitle = result.normalizedText;
      this.ocrConfidence = result.confidence;
      this.debugImageDataUrl = result.debugImageDataUrl;

      const decision = stabilizer?.push(result);
      if (!decision?.accepted || !decision.result) {
        return;
      }

      if (!duplicateDetector?.shouldSpeak(decision.result)) {
        return;
      }

      const detectedAt = Date.now();
      duplicateDetector?.markSpoken(decision.result, detectedAt);
      const speakerMatch = await this.waitForSpeakerMatch(decision.result.capturedAt);
      const speaker = this.activeProfile.speakers.find((candidate) => candidate.id === speakerMatch.speakerId);
      const voiceId = speaker?.assignedTtsVoiceId ?? this.activeProfile.ttsSettings.defaultVoiceId;
      const speed = this.computeSpeechSpeed(decision.result.normalizedText);

      void sidecarClient?.synthesize({
        text: decision.result.normalizedText,
        voiceId,
        speed,
        queueMode: this.activeProfile.ttsSettings.queueMode
      });

      const detectedSubtitle: DetectedSubtitle = {
        ...decision.result,
        acceptedAt: detectedAt,
        speakerId: speakerMatch.speakerId,
        ttsVoiceId: voiceId,
        totalLatencyMs: detectedAt - decision.result.capturedAt
      };
      this.debug.totalLatencyMs = detectedSubtitle.totalLatencyMs ?? 0;
      this.detectedSubtitles.unshift(detectedSubtitle);
      this.detectedSubtitles = this.detectedSubtitles.slice(0, 20);
      this.runtimeStatus.currentSpeakerId = speakerMatch.speakerId;
      this.runtimeStatus.currentVoiceId = voiceId;
    },

    async waitForSpeakerMatch(subtitleCapturedAtMs: number): Promise<ReturnType<SpeakerMatcher['match']>> {
      const settings = this.activeProfile.speakerSettings;
      const matcher = new SpeakerMatcher(settings);
      const deadline = Date.now() + settings.maxSpeakerWaitMs;
      let match = matcher.match(subtitleCapturedAtMs, this.timedSpeakerSegments);

      while (!match.speakerId && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now())));
        });
        match = matcher.match(subtitleCapturedAtMs, this.timedSpeakerSegments);
      }

      return match;
    },

    applySpeakerDetection(sidecarSpeakerId: string, embedding?: number[], similarity?: number): string | undefined {
      const profile = this.activeProfile;
      const mappedSpeakerId = sidecarSpeakerMap.get(sidecarSpeakerId);

      if (!embedding || embedding.length === 0) {
        if (mappedSpeakerId) {
          return mappedSpeakerId;
        }

        return profile.speakers.some((speaker) => speaker.id === sidecarSpeakerId) ? sidecarSpeakerId : undefined;
      }

      const updater = new SpeakerClusterUpdater({
        threshold: profile.speakerSettings.clusteringThreshold,
        defaultVoiceId: profile.ttsSettings.defaultVoiceId
      });
      const result =
        mappedSpeakerId && profile.speakers.some((speaker) => speaker.id === mappedSpeakerId)
          ? updater.updateById(profile.speakers, mappedSpeakerId, embedding, Date.now())
          : updater.updateOrCreate(profile.speakers, embedding, undefined, Date.now());
      sidecarSpeakerMap.set(sidecarSpeakerId, result.cluster.id);

      const allocator = new VoiceAllocator(profile.ttsSettings);
      const assigned = allocator.assign(
        {
          ...result.cluster,
          voiceClassConfidence: result.cluster.voiceClassConfidence || similarity || 0
        },
        result.clusters.filter((speaker) => speaker.id !== result.cluster.id),
        this.settings.voices
      );

      this.settings = replaceActiveProfile(this.settings, {
        ...profile,
        speakers: result.clusters.map((speaker) => (speaker.id === assigned.id ? assigned : speaker)),
        updatedAt: new Date().toISOString()
      });
      void this.saveSettings();
      return assigned.id;
    },

    computeSpeechSpeed(text: string): number {
      const settings = this.activeProfile.ttsSettings;
      if (!settings.autoSpeed) {
        return settings.speed;
      }

      const lengthBoost = Math.min(0.25, Math.max(0, (text.length - 55) / 220));
      return Math.min(1.6, Math.max(0.8, settings.speed + lengthBoost));
    },

    updateCaptureMetrics(metrics: CaptureMetrics): void {
      this.debug.captureFps = metrics.captureFps;
      this.debug.ocrRunsPerSecond = metrics.ocrRunsPerSecond;
      this.debug.ocrLatencyMs = metrics.ocrLatencyMs;
      this.debug.changeScore = metrics.changeScore;
    },

    async showOverlay(): Promise<void> {
      await window.anivox.invoke('overlay:show');
    },

    async editRegion(): Promise<void> {
      await window.anivox.invoke('overlay:set-edit-mode', true);
    },

    async lockRegion(): Promise<void> {
      await window.anivox.invoke('overlay:set-edit-mode', false);
    },

    async toggleFrame(): Promise<void> {
      const state = await window.anivox.invoke('overlay:get-state');
      await window.anivox.invoke('overlay:set-frame-visible', !state.keepFrameVisible);
    },

    async setVideoSource(sourceId: string): Promise<void> {
      const profile = {
        ...this.activeProfile,
        videoSource: sourceId,
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
    },

    async selectProfile(profileId: string): Promise<void> {
      const profile = this.settings.profiles.find((candidate) => candidate.id === profileId);
      if (!profile) {
        return;
      }

      this.settings = {
        ...this.settings,
        activeProfileId: profileId
      };
      await window.anivox.invoke('overlay:update-region', profile.captureRegion);
      this.resetRuntimeServices();
      await this.saveSettings();
    },

    async createProfile(name: string): Promise<void> {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }

      const base = this.activeProfile;
      const profile = {
        ...createDefaultProfile(),
        name: trimmed,
        captureRegion: { ...base.captureRegion },
        videoSource: base.videoSource,
        audioSource: base.audioSource,
        ttsSettings: { ...base.ttsSettings },
        ocrSettings: { ...base.ocrSettings },
        speakerSettings: { ...base.speakerSettings },
        updatedAt: new Date().toISOString()
      };

      this.settings = {
        ...this.settings,
        activeProfileId: profile.id,
        profiles: [...this.settings.profiles, profile]
      };
      await window.anivox.invoke('overlay:update-region', profile.captureRegion);
      this.resetRuntimeServices();
      await this.saveSettings();
    },

    async renameProfile(profileId: string, name: string): Promise<void> {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }

      this.settings = {
        ...this.settings,
        profiles: this.settings.profiles.map((profile) =>
          profile.id === profileId
            ? {
                ...profile,
                name: trimmed,
                updatedAt: new Date().toISOString()
              }
            : profile
        )
      };
      await this.saveSettings();
    },

    async deleteProfile(profileId: string): Promise<void> {
      if (this.settings.profiles.length <= 1) {
        return;
      }

      const profiles = this.settings.profiles.filter((profile) => profile.id !== profileId);
      const activeProfileId = this.settings.activeProfileId === profileId ? profiles[0]?.id : this.settings.activeProfileId;
      if (!activeProfileId) {
        return;
      }

      this.settings = {
        ...this.settings,
        activeProfileId,
        profiles
      };
      const active = activeProfileFrom(this.settings);
      await window.anivox.invoke('overlay:update-region', active.captureRegion);
      this.resetRuntimeServices();
      await this.saveSettings();
    },

    async setAudioSource(sourceId: string): Promise<void> {
      const profile = {
        ...this.activeProfile,
        audioSource: sourceId,
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
    },

    async updateSpeaker(speakerId: string, patch: Partial<AnimeProfile['speakers'][number]>): Promise<void> {
      const allocator = new VoiceAllocator(this.activeProfile.ttsSettings);
      const profile = {
        ...this.activeProfile,
        speakers: this.activeProfile.speakers.map((speaker) => {
          if (speaker.id !== speakerId) {
            return speaker;
          }

          const updated = {
            ...speaker,
            ...patch
          };

          if (patch.voiceClass && !updated.manuallyLockedTtsVoice) {
            return allocator.assign(
              updated,
              this.activeProfile.speakers.filter((candidate) => candidate.id !== speakerId),
              this.settings.voices
            );
          }

          return updated;
        }),
        updatedAt: new Date().toISOString()
      };

      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
    },

    async resetSpeaker(speakerId: string): Promise<void> {
      const profile = {
        ...this.activeProfile,
        speakers: this.activeProfile.speakers.filter((speaker) => speaker.id !== speakerId),
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
      const sidecarIds = [...sidecarSpeakerMap.entries()]
        .filter((entry) => entry[1] === speakerId)
        .map((entry) => entry[0]);
      if (sidecarIds.length === 0) {
        sidecarClient?.resetSpeaker(speakerId);
      } else {
        for (const sidecarId of sidecarIds) {
          sidecarClient?.resetSpeaker(sidecarId);
          sidecarSpeakerMap.delete(sidecarId);
        }
      }
    },

    async testVoice(voice: TtsVoice): Promise<void> {
      await sidecarClient?.synthesize({
        text: 'Dies ist eine deutsche Teststimme.',
        voiceId: voice.id,
        speed: this.activeProfile.ttsSettings.speed,
        queueMode: 'interrupt'
      });
    },

    async stopTts(): Promise<void> {
      sidecarClient?.stopTts();
    },

    downloadModel(modelId: string): void {
      sidecarClient?.downloadModel(modelId);
    },

    async updateVoicePool(voiceId: string, voiceClass: VoiceClass): Promise<void> {
      const profile = this.activeProfile;
      const withoutVoice = (pool: readonly string[]) => pool.filter((candidate) => candidate !== voiceId);
      const maleVoicePool = withoutVoice(profile.ttsSettings.maleVoicePool);
      const femaleVoicePool = withoutVoice(profile.ttsSettings.femaleVoicePool);

      if (voiceClass === 'male') {
        maleVoicePool.push(voiceId);
      } else if (voiceClass === 'female') {
        femaleVoicePool.push(voiceId);
      }

      const ttsSettings = {
        ...profile.ttsSettings,
        maleVoicePool,
        femaleVoicePool
      };
      const allocator = new VoiceAllocator(ttsSettings);
      const speakers = profile.speakers.map((speaker) =>
        speaker.manuallyLockedTtsVoice
          ? speaker
          : allocator.assign(
              speaker,
              profile.speakers.filter((candidate) => candidate.id !== speaker.id),
              this.settings.voices
            )
      );

      this.settings = {
        ...replaceActiveProfile(this.settings, {
          ...profile,
          ttsSettings,
          speakers,
          updatedAt: new Date().toISOString()
        }),
        voices: this.settings.voices.map((voice) =>
          voice.id === voiceId
            ? {
                ...voice,
                voiceClass
              }
            : voice
        )
      };
      await this.saveSettings();
    },

    applyVoiceClass(speakerId: string, voiceClass: VoiceClass, confidence: number): void {
      const profile = this.activeProfile;
      const stableSpeakerId = sidecarSpeakerMap.get(speakerId) ?? speakerId;
      const speaker = profile.speakers.find((candidate) => candidate.id === stableSpeakerId);

      if (!speaker || speaker.manuallyLockedVoiceClass) {
        return;
      }

      const allocator = new VoiceAllocator(profile.ttsSettings);
      const updated = allocator.assign(
        {
          ...speaker,
          voiceClass,
          voiceClassConfidence: confidence
        },
        profile.speakers,
        this.settings.voices
      );

      this.settings = replaceActiveProfile(this.settings, {
        ...profile,
        speakers: profile.speakers.map((candidate) => (candidate.id === stableSpeakerId ? updated : candidate)),
        updatedAt: new Date().toISOString()
      });
      void this.saveSettings();
    },

    async startAudioCapture(sidecarPort: number): Promise<void> {
      const audioSource = this.audioSources.find((source) => source.id === this.activeProfile.audioSource);
      if (!audioSource) {
        return;
      }

      const captureStatus = await window.anivox.invoke('audio-capture:start', {
        source: audioSource,
        sidecarPort
      });
      if (captureStatus.running) {
        return;
      }

      if (audioSource.type === 'system-loopback') {
        await systemAudioCaptureService?.start(audioSource);
        return;
      }

      const fallback = this.audioSources.find((source) => source.type === 'system-loopback' && source.available);
      if (!fallback) {
        this.lastError = captureStatus.error ?? 'Audio-Capture konnte nicht gestartet werden.';
        return;
      }

      this.lastError = `${captureStatus.error ?? 'Process-Loopback konnte nicht gestartet werden.'} Systemaudio-Fallback wird verwendet.`;
      await systemAudioCaptureService?.start(fallback);
    },

    async saveSettings(): Promise<void> {
      this.settings = await window.anivox.invoke('settings:save', this.settings);
    }
  }
});
