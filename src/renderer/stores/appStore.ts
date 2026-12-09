import { defineStore } from 'pinia';
import type { RuntimeStatus } from '@shared/ipc/channels';
import type {
  BrowserBridgePlayerStatePayload,
  BrowserBridgeRoutePayload,
  BrowserBridgeStatus,
  BrowserBridgeSubtitlePayload,
  CrunchyrollPlaybackInfo,
  PlayerEventType,
  PlayerState
} from '@shared/models/browserBridge';
import { BROWSER_BRIDGE_PORT } from '@shared/models/browserBridge';
import type { AnimeProfile, AppSettings, AudioSource, DisplayInfo, VideoSource } from '@shared/models/profile';
import {
  createDefaultSettings,
  normalizeAudioDuckingVolumePercent,
  normalizeTtsTimingOffsetMs
} from '@shared/models/profile';
import type { ApparentAge, CharacterAnalysis, CharacterGender, EpisodeAudioManifest, EpisodeDialogueLine, EpisodePreparationStatus, EpisodeSpeakerAnalysis, LineAnalysis, OpenAiTokenUsage, PreparedAudioPayload, PrerenderLinePayload, VoicePitch } from '@shared/models/episodePreparation';
import { createEpisodeDialogueLines, EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION, resolveEpisodeLineSpeechText } from '@shared/models/episodePreparation';
import type { EpisodePipeline, EpisodePipelineUpdate, EpisodeQueueEntry, EpisodeQueueItem, EpisodeQueueUpdate, EpisodeSubtitleTrackSummary } from '@shared/models/episodeQueue';
import type {
  DetectedSubtitle,
  OcrResult,
  SubtitleCue,
  SubtitleCueDebugRow,
  SubtitleSourceMode,
  SubtitleStyleFilterSettings
} from '@shared/models/subtitle';
import type { ModelStatusItem } from '@shared/sidecar/protocol';
import type { TtsVoice, VoiceClass } from '@shared/models/voice';
import { CuePlaybackTracker, mediaTimeToWallClockMs, secondsToMilliseconds, shouldStopTtsForPlayerState } from '@shared/subtitles/cuePlaybackTracker';
import { findCueIndexAt } from '@shared/subtitles/cueSearch';
import { isSupportedCrunchyrollSubtitleFormat, normalizeSubtitleLanguage, requiresGermanSubtitleTranslation } from '@shared/subtitles/language';
import { createSubtitleCueDebugRow } from '@shared/subtitles/styleFilter';
import { createEpisodeSubtitleEvidence } from '@shared/subtitles/analysisEvidence';
import { hasExplicitAssSpeakerName } from '@shared/subtitles/assParser';
import { DuplicateDetector } from '@shared/utils/DuplicateDetector';
import { SpeakerClusterUpdater } from '@shared/utils/SpeakerClusterUpdater';
import { SpeakerMatcher, type TimedSpeakerSegment } from '@shared/utils/SpeakerMatcher';
import { SubtitleStabilizer } from '@shared/utils/SubtitleStabilizer';
import { SubtitleTextNormalizer } from '@shared/utils/SubtitleTextNormalizer';
import { VoiceAllocator } from '@shared/utils/VoiceAllocator';
import { selectSupertonicVoice } from '@shared/tts/supertonicVoices';
import { qwenTargetLineCount, selectQwenVoice } from '@shared/tts/qwenVoices';
import { animeSeriesId } from '@shared/utils/animeProfile';
import { normalizeTtsText } from '@shared/utils/ttsTextNormalizer';
import { OcrEngine } from '../services/ocrEngine';
import { createPreparedAudioIndex } from '../services/preparedAudioIndex';
import { ScreenCaptureService, type CaptureMetrics } from '../services/screenCaptureService';
import { SidecarClient, type TtsPlaybackStatus } from '../services/sidecarClient';

interface DebugMetrics {
  captureFps: number;
  captureActive: boolean;
  ocrActive: boolean;
  ocrRunsPerSecond: number;
  ocrLatencyMs: number;
  changeScore: number;
  duplicateDetected: boolean;
  audioCaptureActive: boolean;
  audioSourceName: string;
  audioInputSampleRate: number;
  audioInputChannels: number;
  audioInputSamplesPerSecond: number;
  audioRms: number;
  audioPeak: number;
  vadActive: boolean;
  audioBufferMs: number;
  lastSpeechSegmentStartedAtMs: number | undefined;
  lastSpeechSegmentEndedAtMs: number | undefined;
  lastSpeechSegmentExcluded: boolean;
  embeddingCreated: boolean;
  embeddingDimension: number;
  postResampleSampleRate: number;
  postResampleRms: number;
  postResamplePeak: number;
  vadChunksProcessed: number;
  vadPendingSamples: number;
  vadLastDecision: boolean | undefined;
  vadLastProbability: number | undefined;
  vadThreshold: number | undefined;
  vadLastChunkRms: number;
  vadLastChunkPeak: number;
  vadLastError: string | undefined;
  currentSpeakerSimilarity: number;
  selfTtsExclusionActive: boolean;
  voiceClass: VoiceClass;
  voiceClassConfidence: number;
  ttsText: string;
  ttsVoiceId: string | undefined;
  ttsGenerationMs: number;
  ttsPlaybackStatus: TtsPlaybackStatus;
  ttsQueueLength: number;
  totalLatencyMs: number;
}

interface BrowserBridgeState {
  connected: boolean;
  port: number;
  provider?: 'Crunchyroll' | undefined;
  playbackInfo?: CrunchyrollPlaybackInfo | undefined;
  cues: SubtitleCue[];
  subtitleTracks: EpisodeSubtitleTrackSummary[];
  cuesLoadedAtMs?: number | undefined;
  playerState?: PlayerState | undefined;
  playerStateReceivedAtMs?: number | undefined;
  playerEvent?: PlayerEventType | undefined;
  currentCueIndex: number;
  currentCue?: SubtitleCueDebugRow | undefined;
  lastError?: string | undefined;
}

export interface LiveTtsStatus {
  cueIndex: number | null;
  text: string;
  speakerId: string | null;
  speakerName: string;
  attributes: string;
  model: 'Qwen HQ' | 'Supertonic 3' | 'Piper' | 'anderer Fallback' | null;
  voiceId: string | null;
  status: 'idle' | 'generating' | 'ready' | 'playing' | 'error';
  error: string | null;
}

interface TtsDiagnosticEvent {
  at: string;
  stage: string;
  detail: string;
  data?: Record<string, string | number | boolean | null | undefined>;
}

interface EpisodeAnalysisDebug {
  receivedAt: string;
  analysisHash: string;
  fromCache: boolean;
  analysis: EpisodeSpeakerAnalysis | null;
  rawResponseJson: string | null;
}

interface AnimeEpisodeRuntimeState {
  preparation: EpisodePreparationStatus;
  analysisDebug: EpisodeAnalysisDebug | null;
  activeQueueItemId: string | null;
}

interface AppStoreState {
  settingsPanelOpen: boolean;
  episodeQueuePanelOpen: boolean;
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
  browserBridge: BrowserBridgeState;
  subtitleDebugRows: SubtitleCueDebugRow[];
  sidecarConnected: boolean;
  qwenAvailable: boolean;
  qwenAutomaticBatchSize: number | null;
  qwenBatchDevice: 'cuda' | 'cpu' | null;
  supertonicAvailable: boolean;
  audioDuckingAvailable: boolean | null;
  audioDuckingError: string | null;
  liveTts: LiveTtsStatus;
  ttsDiagnostics: TtsDiagnosticEvent[];
  ttsDiagnosticCopyStatus: string;
  lastError: string | undefined;
  openAiTokenUsage: OpenAiTokenUsage | null;
  episodePreparation: EpisodePreparationStatus;
  episodeAnalysisDebug: EpisodeAnalysisDebug | null;
  episodeQueueItems: EpisodeQueueItem[];
  activeQueueItemId: string | null;
  episodeCharacters: CharacterAnalysis[];
  testingCharacterVoiceId: string | null;
  testingCharacterVoiceBySeries: Record<string, string | null>;
  animeEpisodeRuntime: Record<string, AnimeEpisodeRuntimeState>;
  activeEpisodeBySeries: Record<string, string>;
  animeCharactersBySeries: Record<string, CharacterAnalysis[]>;
}

const normalizer = new SubtitleTextNormalizer();
let ocrEngine: OcrEngine | undefined;
let captureService: ScreenCaptureService | undefined;
let sidecarClient: SidecarClient | undefined;
let sidecarReconnectTimer: number | undefined;
let automaticStartTimer: number | undefined;
let automaticStartInFlight = false;
let stabilizer: SubtitleStabilizer | undefined;
let duplicateDetector: DuplicateDetector | undefined;
let saveRegionTimer: number | undefined;
let sidecarSpeakerMap = new Map<string, string>();
let manualVoiceTestsInFlight = 0;
const manualVoiceTestsBySeries = new Map<string, number>();
const cuePlaybackTracker = new CuePlaybackTracker();
const cuePlaybackInFlight = new Set<number>();
let crunchyrollSyncGeneration = 0;
let animeDetectionGeneration = 0;
let detectedBrowserSeriesName: string | undefined;
const profilesBeingDeleted = new Set<string>();
let lastTtsDiagnosticPlayerKey = '';
let lastTtsStopPlayerState = '';
let episodePreparationGeneration = 0;
let episodeQueueWorkerRunning = false;
let episodeQueueWorkerPauseRequested = false;
let episodeQueueWorkerSeriesId: string | null = null;
let episodeQueueWorkerItemId: string | null = null;
let episodeQueueWorkerEpisodeId: string | null = null;
let episodeQueueWorkerJobId: string | null = null;
const EPISODE_ANALYSIS_DEBOUNCE_MS = 3_000;
let episodeAnalysisDebounceTimer: number | undefined;
let episodeAnalysisDebounceGeneration = 0;
let qwenWorkerRunning = false;
let qwenWorkerItemId: string | null = null;
let qwenWorkerGeneration = 0;
let supertonicWorkerRunning = false;
let supertonicWorkerItemId: string | null = null;
let supertonicWorkerGeneration = 0;
const preparationPersistenceByQueueId = new Map<string, Promise<void>>();
let preparedAudioByCue = new Map<number, PreparedAudioPayload>();
let preparedSupertonicAudioByCue = new Map<number, PreparedAudioPayload>();
let episodeSpeakerByCue = new Map<number, string | null>();
let episodeSpeechGroupOwnerByCue = new Map<number, number>();
let episodeTtsTextByCue = new Map<number, string>();
let episodeLineByCue = new Map<number, string>();
let pendingQuotaEpisode: BrowserBridgeSubtitlePayload | undefined;
let pendingQuotaQueueItemId: string | undefined;
const allowLowQuotaQueueItemIds = new Set<string>();
let currentPreparedEpisode: {
  payload: BrowserBridgeSubtitlePayload;
  seriesId: string;
  episodeId: string;
  analysisHash: string;
} | undefined;
interface PreparedEpisodeRuntime {
  payload: BrowserBridgeSubtitlePayload;
  seriesId: string;
  episodeId: string;
  analysisHash: string;
  characters: CharacterAnalysis[];
  preparedAudioByCue: Map<number, PreparedAudioPayload>;
  preparedSupertonicAudioByCue: Map<number, PreparedAudioPayload>;
  preparedAudioQualityByCue: Map<number, 'high' | 'fallback'>;
  speakerByCue: Map<number, string | null>;
  speechGroupOwnerByCue: Map<number, number>;
  ttsTextByCue: Map<number, string>;
  lineByCue: Map<number, string>;
}
const preparedEpisodeByKey = new Map<string, PreparedEpisodeRuntime>();

function plainIpcData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function createIdleEpisodePreparation(model: string, message = 'Keine Episode geladen.'): EpisodePreparationStatus {
  return {
    state: 'idle',
    subtitleLines: 0,
    charactersTotal: 0,
    voicesPrepared: 0,
    renderedLines: 0,
    supertonicRenderedLines: 0,
    qwenPreload: { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
    supertonicPreload: { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
    renderableLines: 0,
    preparedThroughMs: 0,
    totalDurationMs: 0,
    progress: 0,
    analysisFromCache: false,
    model,
    usage: null,
    phaseUsage: { characterIdentification: null, speakerAssignment: null, total: null },
    phaseCache: { characterIdentification: false, speakerAssignment: false },
    tokenUsage: null,
    quotaConfirmationRequired: false,
    animeTitle: null,
    episodeLabel: null,
    message
  };
}

function episodeRuntimeKey(seriesId: string, episodeId: string): string {
  return `${seriesId}\n${episodeId}`;
}

function episodeIdFromPlayback(playback: CrunchyrollPlaybackInfo): string {
  return playback.episodeId ?? playback.assetId ?? animeSeriesId(playback.subtitleUrl);
}

function subtitleTrackSummaries(payload: BrowserBridgeSubtitlePayload): EpisodeSubtitleTrackSummary[] {
  const tracks = payload.subtitleTracks?.length
    ? payload.subtitleTracks
    : [{
        language: payload.playbackInfo.subtitleLanguage,
        format: payload.playbackInfo.subtitleFormat,
        url: payload.playbackInfo.subtitleUrl,
        cues: payload.cues,
        namedCueCount: payload.cues.filter(hasExplicitAssSpeakerName).length
      }];
  return tracks.map((track) => ({
    language: normalizeSubtitleLanguage(track.language) || track.language,
    format: track.format.toLowerCase(),
    cueCount: track.cues.length,
    namedCueCount: track.namedCueCount,
    primary: track.url === payload.playbackInfo.subtitleUrl
  }));
}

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

function systemLoopbackSource(sources: readonly AudioSource[]): AudioSource | undefined {
  return sources.find((source) => source.id === 'system-loopback' || source.type === 'system-loopback');
}

function effectiveAudioSource(profile: AnimeProfile, sources: readonly AudioSource[]): AudioSource | undefined {
  return sources.find((source) => source.id === profile.audioSource) ?? systemLoopbackSource(sources);
}

function browserProcessFallbackSource(sources: readonly AudioSource[]): AudioSource | undefined {
  return sources.find(
    (source) =>
      source.type === 'process-loopback' &&
      source.available &&
      /\b(brave|chrome|msedge|firefox)\.exe\b/i.test(source.name)
  );
}

function neutralLineAnalysis(lineId: string, type: LineAnalysis['type']): LineAnalysis {
  return {
    lineId,
    speakerId: null,
    speechGroupId: null,
    type,
    performance: { emotion: 'neutral', intensity: 0, pace: 'normal', volume: 'normal' }
  };
}

interface EpisodeSpeechRenderUnit {
  id: string;
  lines: EpisodeDialogueLine[];
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
  ttsText: string;
  analysis: LineAnalysis;
  speakerId: string | null;
}

function joinSpeechText(current: string, continuation: string): string {
  const left = current.trimEnd();
  const right = continuation.trimStart();
  if (left.endsWith('-') || left.endsWith('‑')) return `${left.slice(0, -1)}${right}`;
  return `${left} ${right}`.replace(/\s+/g, ' ').trim();
}

function createEpisodeSpeechRenderUnits(
  lines: readonly EpisodeDialogueLine[],
  analyses: ReadonlyMap<string, LineAnalysis>
): EpisodeSpeechRenderUnit[] {
  const units: EpisodeSpeechRenderUnit[] = [];
  for (const line of lines) {
    const analysis = analyses.get(line.id) ?? neutralLineAnalysis(line.id, line.localTypeHint);
    const previous = units[units.length - 1];
    const previousLine = previous?.lines[previous.lines.length - 1];
    const gapMs = previousLine ? line.startMs - previousLine.endMs : Number.POSITIVE_INFINITY;
    const canMerge = Boolean(
      previous && previousLine && analysis.speechGroupId && previous.analysis.speechGroupId === analysis.speechGroupId
      && previous.speakerId === analysis.speakerId
      && previousLine.cueIndex + 1 === line.cueIndex
      && gapMs >= 0 && gapMs <= 1_500
    );
    if (canMerge && previous) {
      previous.lines.push(line);
      previous.endMs = line.endMs;
      previous.text = joinSpeechText(previous.text, resolveEpisodeLineSpeechText(line, analysis));
      continue;
    }
    units.push({
      id: line.id,
      lines: [line],
      cueIndex: line.cueIndex,
      startMs: line.startMs,
      endMs: line.endMs,
      text: resolveEpisodeLineSpeechText(line, analysis),
      ttsText: '',
      analysis,
      speakerId: analysis.speakerId
    });
  }
  return units.map((unit) => ({ ...unit, ttsText: normalizeTtsText(unit.text) }));
}

function orderRenderUnitsForPlayback(units: readonly EpisodeSpeechRenderUnit[], playbackMs: number): EpisodeSpeechRenderUnit[] {
  if (playbackMs <= 0) return [...units];
  const distance = (unit: EpisodeSpeechRenderUnit): number => unit.startMs <= playbackMs && unit.endMs >= playbackMs
    ? 0
    : unit.startMs > playbackMs
      ? unit.startMs - playbackMs
      : 1_000_000_000 + playbackMs - unit.endMs;
  return [...units].sort((left, right) => distance(left) - distance(right));
}

function findCueIndexForTts(
  cues: readonly SubtitleCue[],
  playbackMs: number,
  timingOffsetMs: number
): number {
  const offset = normalizeTtsTimingOffsetMs(timingOffsetMs);
  let candidate = -1;
  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    if (!cue) continue;
    const triggerAtMs = cue.startMs + offset;
    const latestTriggerAtMs = cue.endMs + Math.max(0, offset);
    if (playbackMs >= triggerAtMs && playbackMs <= latestTriggerAtMs) candidate = index;
  }
  return candidate;
}

function preloadIsTerminal(status: EpisodePreparationStatus['qwenPreload']): boolean {
  return status.state === 'complete' || status.state === 'disabled';
}

function deterministicFallbackVoice(character: CharacterAnalysis | undefined, profile: AnimeProfile): string {
  if (!character) return profile.ttsSettings.defaultVoiceId;
  const pool = character.voiceProfile.gender === 'female'
    ? profile.ttsSettings.femaleVoicePool
    : character.voiceProfile.gender === 'male'
      ? profile.ttsSettings.maleVoicePool
      : [];
  if (pool.length === 0) return profile.ttsSettings.defaultVoiceId;
  const seed = [...character.characterId].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return pool[seed % pool.length] ?? profile.ttsSettings.defaultVoiceId;
}

function speechSpeedForProfile(text: string, profile: AnimeProfile): number {
  const settings = profile.ttsSettings;
  if (!settings.autoSpeed) return settings.speed;
  const lengthBoost = Math.min(0.25, Math.max(0, (text.length - 55) / 220));
  return Math.min(1.6, Math.max(0.8, settings.speed + lengthBoost));
}

function referencedCharacterCount(
  lines: readonly { id: string }[],
  analyses: ReadonlyMap<string, LineAnalysis>
): number {
  return new Set(lines.map((line) => analyses.get(line.id)?.speakerId).filter((id): id is string => Boolean(id))).size;
}

function preparedEpisodeThroughMs(
  units: readonly EpisodeSpeechRenderUnit[],
  prepared: ReadonlyMap<number, PreparedAudioPayload>,
  fromMs: number,
  totalDurationMs: number
): number {
  let throughMs = Math.min(totalDurationMs, Math.max(0, fromMs));
  for (const unit of units) {
    if (unit.endMs < fromMs) continue;
    if (!prepared.has(unit.cueIndex)) {
      return Math.max(throughMs, Math.min(totalDurationMs, unit.startMs));
    }
    throughMs = Math.max(throughMs, unit.endMs);
  }
  return totalDurationMs;
}

function formatEpisodeDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatGender(value: CharacterGender): string {
  return ({ male: 'männlich', female: 'weiblich', androgynous: 'androgyn', unknown: 'Geschlecht unbekannt' })[value];
}

function formatApparentAge(value: ApparentAge): string {
  return ({ child: 'Kind', teen: 'jugendlich', young_adult: 'jungerwachsen', adult: 'erwachsen', older: 'älter', unknown: 'Alter unbekannt' })[value];
}

function formatPitch(value: VoicePitch): string {
  return ({ very_low: 'sehr tief', low: 'tief', medium: 'mittel', high: 'hoch', very_high: 'sehr hoch', unknown: 'unbekannt' })[value];
}

export const useAppStore = defineStore('app', {
  state: (): AppStoreState => ({
    settingsPanelOpen: false,
    episodeQueuePanelOpen: false,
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
      captureActive: false,
      ocrActive: false,
      ocrRunsPerSecond: 0,
      ocrLatencyMs: 0,
      changeScore: 0,
      duplicateDetected: false,
      audioCaptureActive: false,
      audioSourceName: 'System Loopback',
      audioInputSampleRate: 0,
      audioInputChannels: 0,
      audioInputSamplesPerSecond: 0,
      audioRms: 0,
      audioPeak: 0,
      vadActive: false,
      audioBufferMs: 0,
      lastSpeechSegmentStartedAtMs: undefined,
      lastSpeechSegmentEndedAtMs: undefined,
      lastSpeechSegmentExcluded: false,
      embeddingCreated: false,
      embeddingDimension: 0,
      postResampleSampleRate: 0,
      postResampleRms: 0,
      postResamplePeak: 0,
      vadChunksProcessed: 0,
      vadPendingSamples: 0,
      vadLastDecision: undefined,
      vadLastProbability: undefined,
      vadThreshold: undefined,
      vadLastChunkRms: 0,
      vadLastChunkPeak: 0,
      vadLastError: undefined,
      currentSpeakerSimilarity: 0,
      selfTtsExclusionActive: false,
      voiceClass: 'unknown',
      voiceClassConfidence: 0,
      ttsText: '',
      ttsVoiceId: undefined,
      ttsGenerationMs: 0,
      ttsPlaybackStatus: 'idle',
      ttsQueueLength: 0,
      totalLatencyMs: 0
    },
    browserBridge: {
      connected: false,
      port: BROWSER_BRIDGE_PORT,
      cues: [],
      subtitleTracks: [],
      currentCueIndex: -1
    },
    subtitleDebugRows: [],
    sidecarConnected: false,
    qwenAvailable: false,
    qwenAutomaticBatchSize: null,
    qwenBatchDevice: null,
    supertonicAvailable: false,
    audioDuckingAvailable: null,
    audioDuckingError: null,
    liveTts: {
      cueIndex: null,
      text: '',
      speakerId: null,
      speakerName: 'unbekannt',
      attributes: 'unbekannt',
      model: null,
      voiceId: null,
      status: 'idle',
      error: null
    },
    ttsDiagnostics: [],
    ttsDiagnosticCopyStatus: '',
    lastError: undefined,
    openAiTokenUsage: null,
    episodePreparation: createIdleEpisodePreparation('gpt-5.6-luna'),
    episodeAnalysisDebug: null,
    episodeQueueItems: [],
    activeQueueItemId: null,
    episodeCharacters: [],
    testingCharacterVoiceId: null,
    testingCharacterVoiceBySeries: {},
    animeEpisodeRuntime: {},
    activeEpisodeBySeries: {},
    animeCharactersBySeries: {}
  }),
  getters: {
    activeProfile(state): AnimeProfile {
      return activeProfileFrom(state.settings);
    },
    activeEpisodeQueueItems(state): EpisodeQueueItem[] {
      const seriesId = activeProfileFrom(state.settings).seriesId;
      return seriesId ? state.episodeQueueItems.filter((item) => item.seriesId === seriesId) : [];
    },
    currentSpeaker(state): string {
      if (
        state.settings.episodePreparation.enabled &&
        episodeSpeakerByCue.has(state.browserBridge.currentCueIndex)
      ) {
        const characterId = episodeSpeakerByCue.get(state.browserBridge.currentCueIndex);
        if (!characterId) return 'unbekannt';
        return state.episodeCharacters.find((character) => character.characterId === characterId)?.canonicalName
          ?? characterId;
      }
      const speakerId = state.runtimeStatus.currentSpeakerId;
      if (!speakerId) return 'unbekannt';
      return state.episodeCharacters.find((character) => character.characterId === speakerId)?.canonicalName
        ?? speakerId;
    },
    currentVoice(state): string {
      if (state.liveTts.voiceId) return state.liveTts.voiceId;
      const id = state.runtimeStatus.currentVoiceId;
      const installedVoice = state.settings.voices.find((voice) => voice.id === id)?.name;
      if (installedVoice) return installedVoice;
      const character = state.episodeCharacters.find((entry) => entry.characterId === id);
      if (character) return `Qwen: ${character.canonicalName ?? character.characterId}`;
      return id ?? 'Default';
    },
    currentPreparedSpeakerId(state): string | null {
      return episodeSpeakerByCue.get(state.browserBridge.currentCueIndex) ?? null;
    },
    effectiveSubtitleSource(state): 'crunchyroll' | 'ocr' {
      const profile = activeProfileFrom(state.settings);
      if (profile.subtitleSource.mode === 'crunchyroll') {
        return 'crunchyroll';
      }

      if (profile.subtitleSource.mode === 'ocr') {
        return 'ocr';
      }

      const info = state.browserBridge.playbackInfo;
      const hasSupportedAss =
        state.browserBridge.connected &&
        state.browserBridge.cues.length > 0 &&
        info !== undefined &&
        isSupportedCrunchyrollSubtitleFormat(info.subtitleFormat);

      return hasSupportedAss ? 'crunchyroll' : 'ocr';
    },
    ttsDiagnosticReport(state): string {
      return JSON.stringify({
        exportedAt: new Date().toISOString(),
        playback: {
          running: state.running,
          paused: state.paused,
          source: state.browserBridge.provider ?? state.settings.profiles.find((profile) => profile.id === state.settings.activeProfileId)?.subtitleSource.mode ?? 'unbekannt',
          playerEvent: state.browserBridge.playerEvent ?? null,
          playerTimeSeconds: state.browserBridge.playerState?.currentTime ?? null,
          playerPaused: state.browserBridge.playerState?.paused ?? null,
          cuesLoaded: state.browserBridge.cues.length,
          currentCueIndex: state.browserBridge.currentCueIndex,
          currentCueText: state.browserBridge.currentCue?.cleanedText ?? null,
          cueInFlight: cuePlaybackInFlight.has(state.browserBridge.currentCueIndex),
          cueAlreadySpoken: cuePlaybackTracker.wasSpoken(state.browserBridge.currentCueIndex)
        },
        tts: {
          sidecarConnected: state.sidecarConnected,
          qwenAvailable: state.qwenAvailable,
          supertonicAvailable: state.supertonicAvailable,
          queueLength: state.debug.ttsQueueLength,
          playbackStatus: state.debug.ttsPlaybackStatus,
          live: state.liveTts,
          lastError: state.lastError ?? state.runtimeStatus.lastError ?? null
        },
        recentEvents: state.ttsDiagnostics
      }, null, 2);
    }
  },
  actions: {
    runtimeForSeries(seriesId: string, requestedEpisodeId?: string): AnimeEpisodeRuntimeState {
      const queued = [...this.episodeQueueItems]
        .filter((item) => item.seriesId === seriesId && (!requestedEpisodeId || item.episodeId === requestedEpisodeId))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
      const episodeId = requestedEpisodeId ?? this.activeEpisodeBySeries[seriesId] ?? queued?.episodeId ?? '__profile__';
      const key = episodeRuntimeKey(seriesId, episodeId);
      const existing = this.animeEpisodeRuntime[key];
      if (existing) return existing;
      const runtime: AnimeEpisodeRuntimeState = {
        preparation: queued?.preparationStatus
          ? plainIpcData(queued.preparationStatus)
          : createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel),
        analysisDebug: queued?.analysis && queued.analysisHash
          ? {
              receivedAt: queued.lastProcessedAt ?? queued.updatedAt,
              analysisHash: queued.analysisHash,
              fromCache: true,
              analysis: queued.analysis,
              rawResponseJson: queued.analysisResponseJson ?? JSON.stringify(queued.analysis, null, 2)
            }
          : null,
        activeQueueItemId: null
      };
      this.animeEpisodeRuntime[key] = runtime;
      return runtime;
    },

    setSeriesPreparation(seriesId: string, status: EpisodePreparationStatus, queueItemId?: string, requestedEpisodeId?: string): void {
      const queueItem = queueItemId ? this.episodeQueueItems.find((candidate) => candidate.id === queueItemId) : undefined;
      const episodeId = requestedEpisodeId ?? queueItem?.episodeId ?? this.activeEpisodeBySeries[seriesId] ?? '__profile__';
      const runtime = this.runtimeForSeries(seriesId, episodeId);
      runtime.preparation = status;
      if (this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId) {
        this.episodePreparation = status;
      }
      if (queueItemId) {
        if (queueItem) queueItem.preparationStatus = plainIpcData(status);
        const previousWrite = preparationPersistenceByQueueId.get(queueItemId) ?? Promise.resolve();
        const nextWrite = previousWrite
          .catch(() => undefined)
          .then(async () => {
            await window.anivox.invoke('episode-queue:update', queueItemId, { preparationStatus: plainIpcData(status) });
          })
          .catch((error: unknown) => {
            if (this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId) {
              this.lastError = `Vorbereitungsstatus konnte nicht gespeichert werden: ${error instanceof Error ? error.message : String(error)}`;
            }
          });
        preparationPersistenceByQueueId.set(queueItemId, nextWrite);
        void nextWrite.finally(() => {
          if (preparationPersistenceByQueueId.get(queueItemId) === nextWrite) preparationPersistenceByQueueId.delete(queueItemId);
        });
      }
    },

    setActiveSeriesPreparation(status: EpisodePreparationStatus): void {
      const seriesId = this.activeProfile.seriesId;
      if (!seriesId) {
        this.episodePreparation = status;
        return;
      }
      const episodeId = this.activeEpisodeBySeries[seriesId];
      const queueItemId = this.episodeQueueItems.find((item) =>
        item.seriesId === seriesId && item.episodeId === episodeId
      )?.id;
      this.setSeriesPreparation(seriesId, status, queueItemId, episodeId);
    },

    setSeriesCharacters(seriesId: string, characters: CharacterAnalysis[]): void {
      this.animeCharactersBySeries[seriesId] = characters;
      if (this.activeProfile.seriesId === seriesId) this.episodeCharacters = characters;
    },

    setSeriesAnalysisDebug(seriesId: string, debug: EpisodeAnalysisDebug | null, requestedEpisodeId?: string): void {
      const episodeId = requestedEpisodeId ?? this.activeEpisodeBySeries[seriesId] ?? '__profile__';
      const runtime = this.runtimeForSeries(seriesId, episodeId);
      runtime.analysisDebug = debug;
      if (this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId) {
        this.episodeAnalysisDebug = debug;
      }
    },

    setSeriesActiveQueueItem(seriesId: string, queueItemId: string | null, requestedEpisodeId?: string): void {
      const episodeId = requestedEpisodeId ?? (queueItemId
        ? this.episodeQueueItems.find((item) => item.id === queueItemId)?.episodeId
        : this.activeEpisodeBySeries[seriesId]);
      this.runtimeForSeries(seriesId, episodeId).activeQueueItemId = queueItemId;
      if (this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId) {
        this.activeQueueItemId = queueItemId;
      }
    },

    restoreActiveSeriesRuntime(): void {
      const seriesId = this.activeProfile.seriesId;
      if (!seriesId) {
        this.episodePreparation = createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel);
        this.episodeAnalysisDebug = null;
        this.episodeCharacters = [];
        this.activeQueueItemId = null;
        this.testingCharacterVoiceId = null;
        return;
      }
      const episodeId = this.activeEpisodeBySeries[seriesId]
        ?? [...this.episodeQueueItems]
          .filter((item) => item.seriesId === seriesId)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]?.episodeId
        ?? '__profile__';
      if (episodeId !== '__profile__') this.activeEpisodeBySeries[seriesId] = episodeId;
      const runtime = this.runtimeForSeries(seriesId, episodeId);
      this.episodePreparation = runtime.preparation;
      this.episodeAnalysisDebug = runtime.analysisDebug;
      this.episodeCharacters = this.animeCharactersBySeries[seriesId] ?? [];
      this.activeQueueItemId = runtime.activeQueueItemId;
      this.testingCharacterVoiceId = this.testingCharacterVoiceBySeries[seriesId] ?? null;
      const prepared = preparedEpisodeByKey.get(episodeRuntimeKey(seriesId, episodeId));
      if (prepared) this.activatePreparedRuntime(prepared);
      else this.clearActivePreparedRuntime();
    },

    activateSeriesEpisode(seriesId: string, episodeId: string): void {
      this.activeEpisodeBySeries[seriesId] = episodeId;
      const runtime = this.runtimeForSeries(seriesId, episodeId);
      const queued = this.episodeQueueItems.find((item) => item.seriesId === seriesId && item.episodeId === episodeId);
      if (!queued && runtime.preparation.message === 'Keine Episode geladen.') {
        runtime.preparation = {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Warte auf Episodenverarbeitung.'),
          animeTitle: this.activeProfile.seriesName ?? this.activeProfile.name,
          episodeLabel: episodeId
        };
      }
      if (this.activeProfile.seriesId !== seriesId) return;
      this.episodePreparation = runtime.preparation;
      this.episodeAnalysisDebug = runtime.analysisDebug;
      this.activeQueueItemId = runtime.activeQueueItemId;
      const prepared = preparedEpisodeByKey.get(episodeRuntimeKey(seriesId, episodeId));
      if (prepared) this.activatePreparedRuntime(prepared);
      else this.clearActivePreparedRuntime();
    },

    clearActivePreparedRuntime(): void {
      preparedAudioByCue = new Map();
      preparedSupertonicAudioByCue = new Map();
      episodeSpeakerByCue = new Map();
      episodeSpeechGroupOwnerByCue = new Map();
      episodeTtsTextByCue = new Map();
      episodeLineByCue = new Map();
      currentPreparedEpisode = undefined;
    },

    activatePreparedRuntime(runtime: PreparedEpisodeRuntime): void {
      if (
        this.activeProfile.seriesId !== runtime.seriesId ||
        this.activeEpisodeBySeries[runtime.seriesId] !== runtime.episodeId
      ) return;
      preparedAudioByCue = new Map(runtime.preparedAudioByCue);
      preparedSupertonicAudioByCue = new Map(runtime.preparedSupertonicAudioByCue);
      episodeSpeakerByCue = new Map(runtime.speakerByCue);
      episodeSpeechGroupOwnerByCue = new Map(runtime.speechGroupOwnerByCue);
      episodeTtsTextByCue = new Map(runtime.ttsTextByCue);
      episodeLineByCue = new Map(runtime.lineByCue);
      this.episodeCharacters = plainIpcData(runtime.characters);
      currentPreparedEpisode = {
        payload: runtime.payload,
        seriesId: runtime.seriesId,
        episodeId: runtime.episodeId,
        analysisHash: runtime.analysisHash
      };
    },

    recordTtsDiagnostic(
      stage: string,
      detail: string,
      data?: Record<string, string | number | boolean | null | undefined>
    ): void {
      const event: TtsDiagnosticEvent = data === undefined
        ? { at: new Date().toISOString(), stage, detail }
        : { at: new Date().toISOString(), stage, detail, data };
      this.ttsDiagnostics = [...this.ttsDiagnostics.slice(-59), event];
    },

    clearTtsDiagnostics(): void {
      this.ttsDiagnostics = [];
      this.ttsDiagnosticCopyStatus = 'Diagnose geleert.';
    },

    async copyTtsDiagnostics(): Promise<void> {
      try {
        await navigator.clipboard.writeText(this.ttsDiagnosticReport);
        this.ttsDiagnosticCopyStatus = 'Diagnose wurde in die Zwischenablage kopiert.';
      } catch (error) {
        this.ttsDiagnosticCopyStatus = `Kopieren fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
    async initialize(): Promise<void> {
      if (this.initialized) {
        return;
      }

      this.settings = await window.anivox.invoke('settings:load');
      this.episodeQueueItems = await window.anivox.invoke('episode-queue:recover');
      this.settings = await window.anivox.invoke('anime-profile:reconcile', plainIpcData(
        [...new Map(this.episodeQueueItems.map((item) => [item.seriesId, {
          seriesId: item.seriesId,
          seriesName: item.animeName
        }])).values()]
      ));
      for (const seriesId of new Set(this.episodeQueueItems.map((item) => item.seriesId))) {
        this.runtimeForSeries(seriesId);
      }
      await this.loadActiveProfileCharacters();
      this.restoreActiveSeriesRuntime();
      await this.refreshOpenAiTokenUsage();
      this.videoSources = await window.anivox.invoke('sources:list-video');
      this.audioSources = await window.anivox.invoke('sources:list-audio');
      this.displays = await window.anivox.invoke('display:list');
      this.registerIpcListeners();
      this.resetRuntimeServices();
      const browserSnapshot = await window.anivox.invoke('browser-bridge:get-snapshot');
      this.applyBrowserBridgeStatus(browserSnapshot.status);
      if (browserSnapshot.route) {
        await this.applyBrowserBridgeRoute(browserSnapshot.route);
      }
      if (browserSnapshot.subtitles) {
        await this.applyBrowserBridgeSubtitles(browserSnapshot.subtitles);
      }
      if (browserSnapshot.playerState) {
        await this.handleBrowserPlayerState(browserSnapshot.playerState);
      }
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
      void this.runEpisodeQueue();
      void this.start();
    },

    registerIpcListeners(): void {
      window.anivox.on('runtime:status', (status) => {
        const hasPiperVoice = this.modelStatus.some((model) => model.kind === 'piper' && model.installed);
        const hasVad = this.modelStatus.some((model) => model.kind === 'vad' && model.installed);
        const hasSpeaker = this.modelStatus.some((model) => model.kind === 'speaker' && model.installed);
        const hasVoiceClassifier = this.modelStatus.some((model) => model.kind === 'voice-classifier' && model.installed);
        this.runtimeStatus = {
          ...status,
          ttsReady: status.active && (hasPiperVoice || this.supertonicAvailable),
          audioReady: status.active && hasVad && hasSpeaker && hasVoiceClassifier
        };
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
        // `audio-capture:start` stops the previous capture first. Its initial
        // `{ running: false }` event can arrive after the successful start
        // response; do not let that stale event overwrite the live state.
        if (!status.running && !status.sourceId && this.running && !this.paused) {
          return;
        }
        this.debug.audioCaptureActive = status.running;
        this.debug.audioSourceName =
          status.sourceName ?? this.audioSources.find((source) => source.id === status.sourceId)?.name ?? this.debug.audioSourceName;
        if (status.error) {
          this.lastError = status.error;
        } else if (status.running && this.lastError?.includes('Sidecar')) {
          this.lastError = undefined;
        }
      });
      window.anivox.on('browser-bridge:status', (status) => {
        this.applyBrowserBridgeStatus(status);
      });
      window.anivox.on('browser-bridge:route', (payload) => {
        void this.applyBrowserBridgeRoute(payload).catch((error: unknown) => {
          this.lastError = `Crunchyroll-Folge konnte nicht zugeordnet werden: ${error instanceof Error ? error.message : String(error)}`;
        });
      });
      window.anivox.on('browser-bridge:subtitles', (payload) => {
        void this.applyBrowserBridgeSubtitles(payload).catch((error: unknown) => {
          this.lastError = `Crunchyroll-Folge konnte nicht aktiviert werden: ${error instanceof Error ? error.message : String(error)}`;
        });
      });
      window.anivox.on('browser-bridge:player-state', (payload) => {
        void this.handleBrowserPlayerState(payload).catch((error: unknown) => {
          this.lastError = `Crunchyroll-Playerstatus konnte nicht verarbeitet werden: ${error instanceof Error ? error.message : String(error)}`;
        });
      });
      window.anivox.on('episode:analysis-progress', (progress) => {
        const current = this.runtimeForSeries(progress.seriesId, progress.episodeId).preparation;
        if (current.state !== 'analyzing') return;
        const queueItemId = this.episodeQueueItems.find((item) =>
          item.seriesId === progress.seriesId && item.episodeId === progress.episodeId
        )?.id;
        this.setSeriesPreparation(progress.seriesId, {
          ...current,
          analysisStage: progress.stage,
          analysisPhaseStartedAtMs: progress.status === 'started' || progress.status === 'request-sent'
            ? progress.atMs
            : current.analysisPhaseStartedAtMs,
          message: progress.message
        }, queueItemId, progress.episodeId);
        this.recordTtsDiagnostic('episode-analysis', progress.message, {
          stage: progress.stage,
          status: progress.status,
          durationMs: progress.durationMs
        });
        if (
          queueItemId &&
          queueItemId === episodeQueueWorkerItemId &&
          episodeQueueWorkerJobId &&
          (progress.stage === 'speaker-assignment' || progress.status === 'completed')
        ) {
          const completedUnits = progress.stage === 'speaker-assignment' &&
            (progress.status === 'cache-hit' || progress.status === 'completed')
            ? 2
            : 1;
          void this.updateEpisodePipeline(queueItemId, 'analysis', episodeQueueWorkerJobId, {
            state: 'in_progress', completedUnits, totalUnits: 2, error: null
          });
        }
      });
    },

    resetRuntimeServices(): void {
      const profile = this.activeProfile;
      sidecarSpeakerMap = new Map();
      this.timedSpeakerSegments = [];
      this.runtimeStatus.currentSpeakerId = undefined;
      this.runtimeStatus.currentVoiceId = undefined;
      this.liveTts = {
        cueIndex: null,
        text: '',
        speakerId: null,
        speakerName: 'unbekannt',
        attributes: 'unbekannt',
        model: null,
        voiceId: null,
        status: 'idle',
        error: null
      };
      this.debug.ttsText = '';
      this.debug.ttsVoiceId = undefined;
      this.debug.ttsPlaybackStatus = 'idle';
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
      cuePlaybackTracker.setCues(this.browserBridge.cues);
    },

    applyBrowserBridgeStatus(status: BrowserBridgeStatus): void {
      this.browserBridge = {
        ...this.browserBridge,
        connected: status.connected,
        port: status.port,
        provider: status.provider,
        lastError: status.lastError,
        ...(status.connected
          ? {}
          : {
              playbackInfo: undefined,
              playerState: undefined,
              playerStateReceivedAtMs: undefined,
              playerEvent: undefined,
              cues: [],
              cuesLoadedAtMs: undefined,
              currentCueIndex: -1,
              currentCue: undefined
            })
      };
      if (status.lastError) {
        this.lastError = status.lastError;
      }

      if (!status.connected) {
        detectedBrowserSeriesName = undefined;
        cuePlaybackTracker.setCues([]);
        cuePlaybackInFlight.clear();
        this.browserBridge.subtitleTracks = [];
      }

      const detectedSeriesName = status.connected ? detectedBrowserSeriesName : undefined;
      if (detectedSeriesName && this.activeProfile.seriesId !== animeSeriesId(detectedSeriesName)) {
        const detectionGeneration = ++animeDetectionGeneration;
        void window.anivox.invoke('anime-profile:ensure', detectedSeriesName, animeSeriesId(detectedSeriesName))
          .then((settings) => {
            if (detectionGeneration === animeDetectionGeneration) return this.applyProfileSettings(settings);
            return undefined;
          })
          .catch((error: unknown) => {
            this.lastError = error instanceof Error ? error.message : String(error);
          });
      }

      void this.syncCaptureModeToSubtitleSource();
    },

    async applyBrowserBridgeSubtitles(payload: BrowserBridgeSubtitlePayload): Promise<void> {
      const detectionGeneration = ++animeDetectionGeneration;
      const detectedSeriesName = payload.playbackInfo.seriesName?.trim();
      detectedBrowserSeriesName = detectedSeriesName;
      if (detectedSeriesName) {
        const settings = await window.anivox.invoke(
          'anime-profile:ensure',
          detectedSeriesName,
          animeSeriesId(detectedSeriesName)
        );
        if (detectionGeneration !== animeDetectionGeneration) return;
        await this.applyProfileSettings(settings);
        if (detectionGeneration !== animeDetectionGeneration) return;
      }
      this.browserBridge = {
        ...this.browserBridge,
        connected: this.browserBridge.connected,
        provider: payload.provider,
        playbackInfo: payload.playbackInfo,
        cues: payload.cues,
        subtitleTracks: subtitleTrackSummaries(payload),
        cuesLoadedAtMs: payload.loadedAtMs,
        currentCueIndex: -1,
        currentCue: undefined
      };
      const detectedSeriesId = this.activeProfile.seriesId ?? animeSeriesId(
        payload.playbackInfo.seriesName ?? this.activeProfile.seriesName ?? this.activeProfile.name
      );
      const detectedEpisodeId = episodeIdFromPlayback(payload.playbackInfo);
      this.activateSeriesEpisode(detectedSeriesId, detectedEpisodeId);
      const queuedEpisode = this.episodeQueueItems.find((item) =>
        item.seriesId === detectedSeriesId && item.episodeId === detectedEpisodeId
      );
      if (this.settings.episodePreparation.enabled && !queuedEpisode) {
        this.scheduleBrowserEpisodeAnalysis();
        const current = this.runtimeForSeries(detectedSeriesId, detectedEpisodeId).preparation;
        this.setSeriesPreparation(detectedSeriesId, {
          ...current,
          state: 'queued',
          subtitleLines: payload.cues.length,
          totalDurationMs: payload.cues.reduce((latest, cue) => Math.max(latest, cue.endMs), 0),
          qwenPreload: this.settings.episodePreparation.qwen.enabled && this.qwenAvailable
            ? { state: 'waiting-analysis', completedLines: 0, totalLines: 0, error: null }
            : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
          supertonicPreload: this.supertonicAvailable
            ? { state: 'waiting-analysis', completedLines: 0, totalLines: 0, error: null }
            : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
          analysisStage: undefined,
          analysisStartedAtMs: undefined,
          analysisPhaseStartedAtMs: undefined,
          tokenUsage: this.openAiTokenUsage,
          quotaConfirmationRequired: false,
          animeTitle: payload.playbackInfo.seriesName ?? this.activeProfile.seriesName ?? this.activeProfile.name,
          episodeLabel: payload.playbackInfo.episodeNumber ?? payload.playbackInfo.episodeTitle ?? detectedEpisodeId,
          message: 'Untertitel erkannt; KI-Analyse startet in 3 Sekunden, sofern keine weitere Folge geöffnet wird.'
        }, undefined, detectedEpisodeId);
      }
      this.subtitleDebugRows = [];
      cuePlaybackTracker.setCues(payload.cues);
      cuePlaybackInFlight.clear();
      crunchyrollSyncGeneration += 1;
      void this.enqueueBrowserEpisode(payload).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const current = this.runtimeForSeries(detectedSeriesId, detectedEpisodeId).preparation;
        this.setSeriesPreparation(detectedSeriesId, {
          ...current,
          state: 'error',
          message: `Folge konnte nicht gespeichert werden: ${message}`
        }, undefined, detectedEpisodeId);
        this.lastError = `Folge konnte nicht gespeichert werden: ${message}`;
      });
      void this.syncCaptureModeToSubtitleSource();
    },

    async applyBrowserBridgeRoute(payload: BrowserBridgeRoutePayload): Promise<void> {
      const detectionGeneration = ++animeDetectionGeneration;
      const seriesName = payload.seriesName.trim();
      if (!seriesName) return;
      detectedBrowserSeriesName = seriesName;
      const seriesId = animeSeriesId(seriesName);
      const settings = await window.anivox.invoke('anime-profile:ensure', seriesName, seriesId);
      if (detectionGeneration !== animeDetectionGeneration) return;
      await this.applyProfileSettings(settings);
      if (detectionGeneration !== animeDetectionGeneration) return;
      this.activateSeriesEpisode(seriesId, payload.episodeId);
      const queued = this.episodeQueueItems.find((item) =>
        item.seriesId === seriesId && item.episodeId === payload.episodeId
      );
      if (!queued) {
        this.setSeriesPreparation(seriesId, {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Neue Folge erkannt; passende Untertitel werden geladen.'),
          animeTitle: seriesName,
          episodeLabel: payload.episodeNumber ?? payload.episodeTitle ?? payload.episodeId,
          tokenUsage: this.openAiTokenUsage
        }, undefined, payload.episodeId);
      }
    },

    async refreshEpisodeQueue(): Promise<void> {
      this.episodeQueueItems = await window.anivox.invoke('episode-queue:list');
      for (const item of this.episodeQueueItems) {
        const runtime = this.animeEpisodeRuntime[episodeRuntimeKey(item.seriesId, item.episodeId)];
        if (!runtime || episodeQueueWorkerItemId === item.id || qwenWorkerItemId === item.id || supertonicWorkerItemId === item.id) continue;
        if (item.preparationStatus) runtime.preparation = plainIpcData(item.preparationStatus);
        if (item.analysis && item.analysisHash) {
          runtime.analysisDebug = {
            receivedAt: item.lastProcessedAt ?? item.updatedAt,
            analysisHash: item.analysisHash,
            fromCache: true,
            analysis: item.analysis,
            rawResponseJson: item.analysisResponseJson ?? JSON.stringify(item.analysis, null, 2)
          };
        }
      }
      this.restoreActiveSeriesRuntime();
    },

    async enqueueBrowserEpisode(payload: BrowserBridgeSubtitlePayload): Promise<void> {
      const seriesName = payload.playbackInfo.seriesName?.trim()
        || this.activeProfile.seriesName?.trim()
        || this.activeProfile.name.trim()
        || 'Unbekannte Serie';
      const episodeId = episodeIdFromPlayback(payload.playbackInfo);
      const seriesId = payload.playbackInfo.seriesName?.trim()
        ? animeSeriesId(payload.playbackInfo.seriesName)
        : this.activeProfile.seriesId ?? animeSeriesId(seriesName);
      let assFileName = 'crunchyroll.ass';
      try {
        assFileName = new URL(payload.playbackInfo.subtitleUrl).pathname.split('/').pop() || assFileName;
      } catch {
        // Der Dateiname ist nur Anzeige-Metadatum.
      }
      const result = await window.anivox.invoke('episode-queue:enqueue', plainIpcData({
        seriesId,
        episodeId,
        animeName: seriesName,
        assFileName,
        payload
      }));
      if (result.changed && episodeQueueWorkerItemId === result.item.id) {
        episodePreparationGeneration += 1;
      }
      if (result.changed) {
        const preparedKey = episodeRuntimeKey(result.item.seriesId, result.item.episodeId);
        preparedEpisodeByKey.delete(preparedKey);
        if (
          currentPreparedEpisode?.seriesId === result.item.seriesId &&
          currentPreparedEpisode.episodeId === result.item.episodeId
        ) this.clearActivePreparedRuntime();
      }
      await this.refreshEpisodeQueue();
      const storedItem = this.episodeQueueItems.find((item) => item.id === result.item.id) ?? result.item;
      const runtime = this.runtimeForSeries(storedItem.seriesId, storedItem.episodeId);
      if (storedItem.preparationStatus && episodeQueueWorkerItemId !== storedItem.id) {
        runtime.preparation = plainIpcData(storedItem.preparationStatus);
      } else if (!storedItem.preparationStatus && runtime.preparation.state === 'idle') {
        runtime.preparation = {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Folge wartet auf einen freien Analyse-Worker.'),
          state: 'queued',
          subtitleLines: storedItem.totalSubtitles,
          animeTitle: storedItem.animeName,
          episodeLabel: storedItem.episodeNumber ?? storedItem.episodeTitle ?? storedItem.episodeId
        };
      }
      if (
        this.activeProfile.seriesId === storedItem.seriesId &&
        this.activeEpisodeBySeries[storedItem.seriesId] === storedItem.episodeId
      ) this.activateSeriesEpisode(storedItem.seriesId, storedItem.episodeId);
      if (!result.changed && result.item.analysis && result.item.analysisHash) {
        await this.activateQueuedEpisode(storedItem, payload);
      }
      const currentNeedsAnalysis = ['not_started', 'partial'].includes(storedItem.pipelines.analysis.state)
        && !storedItem.analysis;
      if (
        currentNeedsAnalysis &&
        this.activeProfile.seriesId === storedItem.seriesId &&
        this.activeEpisodeBySeries[storedItem.seriesId] === storedItem.episodeId &&
        episodeAnalysisDebounceTimer === undefined &&
        episodeQueueWorkerRunning &&
        episodeQueueWorkerItemId &&
        episodeQueueWorkerItemId !== storedItem.id
      ) {
        // Selecting an episode is itself the priority signal. Requiring a
        // separate UI click let an older background API request delay the
        // current episode for minutes.
        await this.cancelRunningAnalysisAndStartCurrentEpisode();
        return;
      }
      void this.runEpisodeQueue();
    },

    scheduleBrowserEpisodeAnalysis(): void {
      if (!this.settings.episodePreparation.enabled) return;
      const generation = ++episodeAnalysisDebounceGeneration;
      if (episodeAnalysisDebounceTimer !== undefined) {
        window.clearTimeout(episodeAnalysisDebounceTimer);
      }
      episodeAnalysisDebounceTimer = window.setTimeout(() => {
        episodeAnalysisDebounceTimer = undefined;
        if (generation !== episodeAnalysisDebounceGeneration) return;
        void this.resumeBrowserEpisodeAnalysisAfterDebounce();
      }, EPISODE_ANALYSIS_DEBOUNCE_MS);
    },

    async resumeBrowserEpisodeAnalysisAfterDebounce(): Promise<void> {
      if (!this.settings.episodePreparation.enabled) return;
      const activeSeriesId = this.activeProfile.seriesId;
      const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
      const activeItem = activeSeriesId && activeEpisodeId
        ? this.episodeQueueItems.find((item) => item.seriesId === activeSeriesId && item.episodeId === activeEpisodeId)
        : undefined;
      const activeNeedsAnalysis = Boolean(
        activeItem && !activeItem.analysis && ['not_started', 'partial'].includes(activeItem.pipelines.analysis.state)
      );
      if (activeNeedsAnalysis && episodeQueueWorkerRunning && episodeQueueWorkerItemId !== activeItem?.id) {
        await this.cancelRunningAnalysisAndStartCurrentEpisode();
        return;
      }
      void this.runEpisodeQueue();
    },

    async runAnalysisQueue(): Promise<void> {
      if (
        episodeQueueWorkerRunning ||
        episodeQueueWorkerPauseRequested ||
        episodeAnalysisDebounceTimer !== undefined ||
        !this.settings.episodePreparation.enabled
      ) return;
      episodeQueueWorkerRunning = true;
      try {
        while (this.settings.episodePreparation.enabled && !episodeQueueWorkerPauseRequested) {
          if (episodeAnalysisDebounceTimer !== undefined) break;
          const activeSeriesId = this.activeProfile.seriesId;
          const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
          const jobId = crypto.randomUUID();
          const entry = await window.anivox.invoke(
            'episode-queue:claim-pipeline', 'analysis', jobId, activeSeriesId, activeEpisodeId
          );
          if (!entry || profilesBeingDeleted.has(entry.item.seriesId)) break;
          episodeQueueWorkerSeriesId = entry.item.seriesId;
          episodeQueueWorkerItemId = entry.item.id;
          episodeQueueWorkerEpisodeId = entry.item.episodeId;
          episodeQueueWorkerJobId = jobId;
          this.setSeriesActiveQueueItem(entry.item.seriesId, entry.item.id, entry.item.episodeId);
          await this.refreshEpisodeQueue();
          const generation = ++episodePreparationGeneration;
          try {
            const allowLowQuota = allowLowQuotaQueueItemIds.delete(entry.item.id);
            await this.prepareEpisode(entry.payload, generation, allowLowQuota, entry.item.id, true);
            if (generation !== episodePreparationGeneration) {
              await this.updateEpisodePipeline(entry.item.id, 'analysis', jobId, { state: 'not_started', error: null });
              continue;
            }
            await preparationPersistenceByQueueId.get(entry.item.id)?.catch(() => undefined);
            const stored = await window.anivox.invoke('episode-queue:get', entry.item.id);
            const analysisComplete = Boolean(stored?.item.analysis && stored.item.analysisHash);
            const message = stored?.item.error ?? null;
            await this.updateEpisodePipeline(entry.item.id, 'analysis', jobId, {
              state: analysisComplete ? 'completed' : 'failed',
              completedUnits: analysisComplete ? 2 : 0,
              totalUnits: 2,
              error: analysisComplete ? null : message ?? 'KI-Analyse wurde nicht abgeschlossen.'
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await this.updateEpisodePipeline(entry.item.id, 'analysis', jobId, {
              state: generation === episodePreparationGeneration ? 'failed' : 'not_started',
              error: generation === episodePreparationGeneration ? message : null
            });
          } finally {
            this.setSeriesActiveQueueItem(entry.item.seriesId, null, entry.item.episodeId);
            episodeQueueWorkerSeriesId = null;
            episodeQueueWorkerItemId = null;
            episodeQueueWorkerEpisodeId = null;
            episodeQueueWorkerJobId = null;
          }
        }
      } finally {
        episodeQueueWorkerRunning = false;
        await this.refreshEpisodeQueue();
        void this.runEpisodeQueue();
      }
    },

    async cancelRunningAnalysisAndStartCurrentEpisode(): Promise<void> {
      const targetSeriesId = this.activeProfile.seriesId;
      const targetEpisodeId = targetSeriesId ? this.activeEpisodeBySeries[targetSeriesId] : undefined;
      if (!targetSeriesId || !targetEpisodeId) {
        this.lastError = 'Für die aktuell geöffnete Folge wurde noch keine gespeicherte Analyse-Warteschlange angelegt.';
        return;
      }

      await this.refreshEpisodeQueue();
      const target = this.episodeQueueItems.find((item) =>
        item.seriesId === targetSeriesId && item.episodeId === targetEpisodeId
      );
      if (!target) {
        this.lastError = 'Die aktuell geöffnete Folge ist noch nicht persistent in der Analyse-Warteschlange verfügbar.';
        return;
      }

      const runningItemId = episodeQueueWorkerItemId;
      const runningSeriesId = episodeQueueWorkerSeriesId;
      const runningEpisodeId = episodeQueueWorkerEpisodeId;
      if (!episodeQueueWorkerRunning || !runningItemId || !runningSeriesId || !runningEpisodeId) {
        await this.updateQueuedEpisode(target.id, { status: 'waiting', error: null });
        void this.runEpisodeQueue();
        return;
      }
      if (runningItemId === target.id) return;

      // Stop claiming further work first. The generation token makes every
      // late renderer-side completion of the interrupted job resumable rather
      // than letting it overwrite the newly active episode's runtime state.
      episodeQueueWorkerPauseRequested = true;
      episodePreparationGeneration += 1;
      this.lastError = undefined;
      try {
        await window.anivox.invoke('episode:cancel-analysis', runningSeriesId, runningEpisodeId);
        while (episodeQueueWorkerRunning) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
        }

        const interrupted = this.episodeQueueItems.find((item) => item.id === runningItemId);
        if (interrupted) {
          const preparationStatus: EpisodePreparationStatus = {
            ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Analyse zugunsten der aktuell geöffneten Folge angehalten; Fortsetzung wartet.'),
            state: 'queued',
            animeTitle: interrupted.animeName,
            episodeLabel: interrupted.episodeNumber ?? interrupted.episodeTitle ?? interrupted.episodeId
          };
          this.setSeriesPreparation(interrupted.seriesId, preparationStatus, interrupted.id, interrupted.episodeId);
          await this.updateQueuedEpisode(interrupted.id, {
            status: 'waiting',
            error: null,
            preparationStatus
          });
        }

        const targetStatus: EpisodePreparationStatus = {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Analyse wird jetzt priorisiert gestartet.'),
          state: 'queued',
          animeTitle: target.animeName,
          episodeLabel: target.episodeNumber ?? target.episodeTitle ?? target.episodeId
        };
        this.setSeriesPreparation(target.seriesId, targetStatus, target.id, target.episodeId);
        await this.updateQueuedEpisode(target.id, {
          status: 'waiting',
          error: null,
          preparationStatus: targetStatus
        });
      } catch (error) {
        this.lastError = `Laufende Episodenanalyse konnte nicht abgebrochen werden: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        episodeQueueWorkerPauseRequested = false;
        void this.runEpisodeQueue();
      }
    },

    async runEpisodeQueue(): Promise<void> {
      if (episodeQueueWorkerPauseRequested || !this.settings.episodePreparation.enabled) return;
      void this.runAnalysisQueue();
      if (sidecarClient?.connected) {
        void this.runTtsPreloadQueue('qwen');
        void this.runTtsPreloadQueue('supertonic');
      }
    },

    async runTtsPreloadQueue(engine: 'qwen' | 'supertonic'): Promise<void> {
      const alreadyRunning = engine === 'qwen' ? qwenWorkerRunning : supertonicWorkerRunning;
      if (alreadyRunning || episodeQueueWorkerPauseRequested || !this.settings.episodePreparation.enabled || !sidecarClient?.connected) return;
      if (engine === 'qwen') qwenWorkerRunning = true;
      else supertonicWorkerRunning = true;
      try {
        while (this.settings.episodePreparation.enabled && !episodeQueueWorkerPauseRequested && sidecarClient?.connected) {
          const activeSeriesId = this.activeProfile.seriesId;
          const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
          const jobId = crypto.randomUUID();
          const entry = await window.anivox.invoke(
            'episode-queue:claim-pipeline', engine, jobId, activeSeriesId, activeEpisodeId
          );
          if (!entry) break;
          if (profilesBeingDeleted.has(entry.item.seriesId)) {
            await this.updateEpisodePipeline(entry.item.id, engine, jobId, { state: 'partial', error: null });
            break;
          }
          const generation = engine === 'qwen' ? ++qwenWorkerGeneration : ++supertonicWorkerGeneration;
          if (engine === 'qwen') qwenWorkerItemId = entry.item.id;
          else supertonicWorkerItemId = entry.item.id;
          try {
            await this.preloadEpisodeEngine(entry, engine, jobId, generation);
          } catch (error) {
            const disconnected = !sidecarClient?.connected;
            const message = error instanceof Error ? error.message : String(error);
            await this.updateEpisodePipeline(entry.item.id, engine, jobId, {
              state: disconnected ? (entry.item.pipelines[engine].completedUnits > 0 ? 'partial' : 'not_started') : 'failed',
              error: disconnected ? null : message
            });
            const current = this.runtimeForSeries(entry.item.seriesId, entry.item.episodeId).preparation;
            const failedPreload = {
              ...(engine === 'qwen' ? current.qwenPreload : current.supertonicPreload),
              state: disconnected ? 'waiting-preload' as const : 'error' as const,
              error: disconnected ? null : message
            };
            this.setSeriesPreparation(entry.item.seriesId, {
              ...current,
              state: disconnected ? 'queued' : 'error',
              [engine === 'qwen' ? 'qwenPreload' : 'supertonicPreload']: failedPreload,
              message: disconnected ? 'Lokaler Sidecar getrennt; Preload wird später fortgesetzt.' : `${engine === 'qwen' ? 'Qwen' : 'Supertonic'}-Preload fehlgeschlagen: ${message}`
            }, entry.item.id, entry.item.episodeId);
          } finally {
            await preparationPersistenceByQueueId.get(entry.item.id)?.catch(() => undefined);
            if (engine === 'qwen' && qwenWorkerItemId === entry.item.id) qwenWorkerItemId = null;
            if (engine === 'supertonic' && supertonicWorkerItemId === entry.item.id) supertonicWorkerItemId = null;
          }
          await this.refreshEpisodeQueue();
        }
      } finally {
        if (engine === 'qwen') {
          qwenWorkerRunning = false;
          qwenWorkerItemId = null;
        } else {
          supertonicWorkerRunning = false;
          supertonicWorkerItemId = null;
        }
        await this.refreshEpisodeQueue();
      }
    },

    async preloadEpisodeEngine(
      entry: EpisodeQueueEntry,
      engine: 'qwen' | 'supertonic',
      jobId: string,
      generation: number
    ): Promise<void> {
      const { item, payload } = entry;
      const analysis = item.analysis;
      const analysisHash = item.analysisHash;
      if (!analysis || !analysisHash) {
        await this.updateEpisodePipeline(item.id, engine, jobId, { state: 'not_started', error: null });
        return;
      }
      const engineEnabled = engine === 'qwen'
        ? this.settings.episodePreparation.qwen.enabled && this.qwenAvailable
        : this.supertonicAvailable;
      if (!engineEnabled) {
        await this.updateEpisodePipeline(item.id, engine, jobId, { state: 'disabled', completedUnits: 0, totalUnits: 0, error: null });
        const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
        this.setSeriesPreparation(item.seriesId, {
          ...current,
          [engine === 'qwen' ? 'qwenPreload' : 'supertonicPreload']: { state: 'disabled', completedLines: 0, totalLines: 0, error: null }
        }, item.id, item.episodeId);
        return;
      }

      const profile = this.settings.profiles.find((candidate) => candidate.seriesId === item.seriesId) ?? this.activeProfile;
      const lines = createEpisodeDialogueLines(payload.cues, profile.subtitleSource.crunchyrollStyleFilter)
        .filter((line) => line.text.length > 0);
      const analyses = new Map(analysis.lines.map((line) => [line.lineId, line]));
      const renderable = lines.filter((line) => {
        const type = analyses.get(line.id)?.type ?? line.localTypeHint;
        return type === 'dialogue' || type === 'narration' || type === 'unknown';
      });
      const allUnits = createEpisodeSpeechRenderUnits(renderable, analyses);
      // Qwen also owns lines whose speaker could not be identified. Those lines
      // use a dedicated neutral voice while their actual speakerId stays null.
      const units = allUnits;
      const totalLines = units.reduce((total, unit) => total + unit.lines.length, 0);
      let manifest = await window.anivox.invoke('episode:load-audio-manifest', item.seriesId, item.episodeId, analysisHash);
      const manifestByLine = new Map((manifest?.lines ?? []).map((line) => [line.lineId, line]));
      let completedLines = units.reduce((total, unit) => {
        const audio = manifestByLine.get(unit.id)?.[engine];
        return total + (audio?.engine === engine ? unit.lines.length : 0);
      }, 0);
      // Loading a persisted render is itself a playback event. Previously the
      // worker counted and skipped these entries, leaving them absent from the
      // renderer until another code path happened to hydrate the whole episode.
      for (const unit of units) {
        const cached = manifestByLine.get(unit.id)?.[engine];
        if (cached?.engine === engine) {
          this.publishPreparedEngineAudio(
            item,
            payload,
            allUnits,
            analysis.characters,
            unit,
            { ...cached, speakerId: cached.speakerId ?? unit.speakerId },
            engine
          );
        }
      }
      if (totalLines === 0 || completedLines >= totalLines) {
        await this.updateEpisodePipeline(item.id, engine, jobId, {
          state: 'completed', completedUnits: totalLines, totalUnits: totalLines, error: null
        });
        const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
        const preload = { state: 'complete' as const, completedLines: totalLines, totalLines, error: null };
        this.setSeriesPreparation(item.seriesId, {
          ...current,
          state: preloadIsTerminal(engine === 'qwen' ? current.supertonicPreload : current.qwenPreload) ? 'ready' : current.state,
          [engine === 'qwen' ? 'qwenPreload' : 'supertonicPreload']: preload,
          message: `${engine === 'qwen' ? 'Qwen HQ' : 'Supertonic 3'} ist vollständig im Cache vorhanden.`
        }, item.id, item.episodeId);
        return;
      }

      const characters = new Map(analysis.characters.map((character) => [character.characterId, character]));
      const orderedUnits = orderRenderUnitsForPlayback(
        units,
        this.activeProfile.seriesId === item.seriesId && this.activeEpisodeBySeries[item.seriesId] === item.episodeId
          ? Math.round((this.browserBridge.playerState?.currentTime ?? 0) * 1000)
          : 0
      );
      const attemptedVoices = new Set<string>();
      const failedVoices = new Set<string>();
      let failedLines = 0;
      const updateVisibleStatus = (state: 'running' | 'complete' | 'error', error: string | null): void => {
        const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
        const preload = { state, completedLines, totalLines, error };
        const qwenLines = engine === 'qwen' ? completedLines : current.qwenPreload.completedLines;
        const supertonicLines = engine === 'supertonic' ? completedLines : current.supertonicPreload.completedLines;
        this.setSeriesPreparation(item.seriesId, {
          ...current,
          state: state === 'error' ? 'error' : state === 'complete' && preloadIsTerminal(engine === 'qwen' ? current.supertonicPreload : current.qwenPreload) ? 'ready' : 'rendering',
          renderedLines: Math.max(qwenLines, supertonicLines),
          supertonicRenderedLines: supertonicLines,
          renderableLines: renderable.length,
          progress: renderable.length > 0 ? Math.round(100 * Math.max(qwenLines, supertonicLines) / renderable.length) : 100,
          [engine === 'qwen' ? 'qwenPreload' : 'supertonicPreload']: preload,
          message: `${engine === 'qwen' ? 'Qwen HQ' : 'Supertonic 3'}: ${completedLines} / ${totalLines} Sprachzeilen vorbereitet.`
        }, item.id, item.episodeId);
      };
      updateVisibleStatus('running', null);
      await this.updateEpisodePipeline(item.id, engine, jobId, {
        state: 'in_progress', completedUnits: completedLines, totalUnits: totalLines, error: null
      });

      const shouldYieldPreload = async (): Promise<boolean> => {
        const expectedGeneration = engine === 'qwen' ? qwenWorkerGeneration : supertonicWorkerGeneration;
        if (generation !== expectedGeneration || episodeQueueWorkerPauseRequested || profilesBeingDeleted.has(item.seriesId)) {
          await this.updateEpisodePipeline(item.id, engine, jobId, {
            state: completedLines > 0 ? 'partial' : 'not_started', completedUnits: completedLines, totalUnits: totalLines, error: null
          });
          return true;
        }
        if (!sidecarClient?.connected) {
          await this.updateEpisodePipeline(item.id, engine, jobId, {
            state: completedLines > 0 ? 'partial' : 'not_started', completedUnits: completedLines, totalUnits: totalLines, error: null
          });
          return true;
        }
        const activeSeriesId = this.activeProfile.seriesId;
        const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
        const currentChanged = Boolean(activeEpisodeId && (activeSeriesId !== item.seriesId || activeEpisodeId !== item.episodeId));
        const activeNeedsThisEngine = currentChanged && this.episodeQueueItems.some((candidate) =>
          candidate.seriesId === activeSeriesId && candidate.episodeId === activeEpisodeId && candidate.analysis &&
          ['not_started', 'partial'].includes(candidate.pipelines[engine].state)
        );
        if (activeNeedsThisEngine) {
          await this.updateEpisodePipeline(item.id, engine, jobId, {
            state: completedLines > 0 ? 'partial' : 'not_started', completedUnits: completedLines, totalUnits: totalLines, error: null
          });
          return true;
        }
        return false;
      };
      const requestForUnit = (unit: EpisodeSpeechRenderUnit): PrerenderLinePayload => {
        const analyzedCharacter = unit.speakerId ? characters.get(unit.speakerId) : undefined;
        const qwenVoice = engine === 'qwen' ? selectQwenVoice(unit.speakerId, characters) : undefined;
        const pace = unit.analysis.performance.pace === 'fast' ? 1.08 : unit.analysis.performance.pace === 'slow' ? 0.94 : 1;
        return {
          seriesId: item.seriesId,
          text: unit.ttsText,
          language: 'German',
          qwenVoiceId: qwenVoice?.voiceId,
          speakerId: unit.speakerId,
          character: qwenVoice ? plainIpcData(qwenVoice.character) : (analyzedCharacter ? plainIpcData(analyzedCharacter) : null),
          performance: plainIpcData(unit.analysis.performance),
          qwen: plainIpcData(engine === 'qwen'
            ? this.settings.episodePreparation.qwen
            : { ...this.settings.episodePreparation.qwen, enabled: false }),
          fallbackVoiceId: deterministicFallbackVoice(analyzedCharacter, profile),
          supertonicVoiceId: selectSupertonicVoice(analyzedCharacter, unit.speakerId ?? undefined),
          speed: Math.min(1.6, Math.max(0.8, speechSpeedForProfile(unit.ttsText, profile) * pace)),
          referenceSpeed: profile.ttsSettings.speed,
          availableDurationMs: unit.endMs - unit.startMs
        };
      };

      try {
        if (engine === 'qwen') {
          // Build every missing character reference while only VoiceDesign is
          // resident. The sidecar releases it before loading/using Base.
          const voicesToPrepare = new Map<string, ReturnType<typeof selectQwenVoice>>();
          for (const unit of orderedUnits) {
            if (manifestByLine.get(unit.id)?.qwen?.engine === 'qwen') continue;
            const voice = selectQwenVoice(unit.speakerId, characters);
            voicesToPrepare.set(voice.voiceId, voice);
          }
          for (const qwenVoice of voicesToPrepare.values()) {
            if (await shouldYieldPreload()) return;
            attemptedVoices.add(qwenVoice.voiceId);
            const voice = await sidecarClient?.prepareQwenVoice({
              seriesId: item.seriesId,
              character: plainIpcData(qwenVoice.character),
              qwen: plainIpcData(this.settings.episodePreparation.qwen),
              referenceSpeed: profile.ttsSettings.speed
            });
            if (!voice?.prepared) failedVoices.add(qwenVoice.voiceId);
          }
          await sidecarClient?.releaseQwenVoiceDesign().catch(() => undefined);
          if (await shouldYieldPreload()) return;

          const pendingUnits = orderedUnits.filter((unit) => {
            if (manifestByLine.get(unit.id)?.qwen?.engine === 'qwen') return false;
            const voice = selectQwenVoice(unit.speakerId, characters);
            if (!failedVoices.has(voice.voiceId)) return true;
            failedLines += unit.lines.length;
            return false;
          });
          let batchOffset = 0;
          while (batchOffset < pendingUnits.length) {
            if (await shouldYieldPreload()) return;
            const offeredUnits = pendingUnits.slice(batchOffset, batchOffset + 4);
            const batch = await sidecarClient?.prerenderQwenBatch(offeredUnits.map(requestForUnit));
            if (!batch || batch.items.length === 0) {
              failedLines += offeredUnits.reduce((total, unit) => total + unit.lines.length, 0);
              batchOffset += offeredUnits.length;
              continue;
            }
            this.qwenAutomaticBatchSize = Math.max(1, batch.batchSize);
            this.qwenBatchDevice = batch.device;
            const consumedUnits = offeredUnits.slice(0, batch.items.length);
            const ownership = await this.updateEpisodePipeline(item.id, engine, jobId, {
              state: 'in_progress', completedUnits: completedLines, totalUnits: totalLines, error: null
            });
            if (!ownership) return;
            for (let index = 0; index < consumedUnits.length; index += 1) {
              const unit = consumedUnits[index]!;
              const audio = batch.items[index];
              if (!audio || audio.engine !== 'qwen') {
                failedLines += unit.lines.length;
                continue;
              }
              const boundAudio = { ...audio, speakerId: unit.speakerId };
              manifest = await window.anivox.invoke(
                'episode:update-audio-manifest-line', item.seriesId, item.episodeId, analysisHash,
                unit.id, engine, plainIpcData(boundAudio), item.id, jobId
              );
              if (!manifest) return;
              const storedLine = manifest.lines.find((line) => line.lineId === unit.id);
              if (storedLine) manifestByLine.set(unit.id, storedLine);
              completedLines += unit.lines.length;
              this.publishPreparedEngineAudio(item, payload, allUnits, analysis.characters, unit, boundAudio, engine);
            }
            batchOffset += consumedUnits.length;
            await this.updateEpisodePipeline(item.id, engine, jobId, {
              state: 'in_progress', completedUnits: completedLines, totalUnits: totalLines, error: null
            });
            updateVisibleStatus('running', null);
          }
        } else {
          for (const unit of orderedUnits) {
            if (await shouldYieldPreload()) return;
            if (manifestByLine.get(unit.id)?.[engine]?.engine === engine) continue;
            const audio = await sidecarClient?.prerenderSupertonic(requestForUnit(unit));
            const ownership = await this.updateEpisodePipeline(item.id, engine, jobId, {
              state: 'in_progress', completedUnits: completedLines, totalUnits: totalLines, error: null
            });
            if (!ownership) return;
            if (!audio || audio.engine !== engine) {
              failedLines += unit.lines.length;
              continue;
            }
            const boundAudio = { ...audio, speakerId: unit.speakerId };
            manifest = await window.anivox.invoke(
              'episode:update-audio-manifest-line', item.seriesId, item.episodeId, analysisHash,
              unit.id, engine, plainIpcData(boundAudio), item.id, jobId
            );
            if (!manifest) return;
            const storedLine = manifest.lines.find((line) => line.lineId === unit.id);
            if (storedLine) manifestByLine.set(unit.id, storedLine);
            completedLines += unit.lines.length;
            this.publishPreparedEngineAudio(item, payload, allUnits, analysis.characters, unit, boundAudio, engine);
            await this.updateEpisodePipeline(item.id, engine, jobId, {
              state: 'in_progress', completedUnits: completedLines, totalUnits: totalLines, error: null
            });
            updateVisibleStatus('running', null);
          }
        }
      } finally {
        if (engine === 'qwen') await sidecarClient?.releaseQwenVoiceDesign().catch(() => undefined);
      }

      const error = failedLines > 0 ? `${failedLines} Sprachzeilen konnten nicht mit ${engine === 'qwen' ? 'Qwen HQ' : 'Supertonic 3'} erzeugt werden.` : null;
      const completed = completedLines >= totalLines;
      const disconnected = !sidecarClient?.connected;
      await this.updateEpisodePipeline(item.id, engine, jobId, {
        state: completed
          ? 'completed'
          : disconnected
            ? (completedLines > 0 ? 'partial' : 'not_started')
            : 'failed',
        completedUnits: completedLines,
        totalUnits: totalLines,
        error: disconnected ? null : error
      });
      if (disconnected) {
        const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
        this.setSeriesPreparation(item.seriesId, {
          ...current,
          state: 'queued',
          [engine === 'qwen' ? 'qwenPreload' : 'supertonicPreload']: {
            ...(engine === 'qwen' ? current.qwenPreload : current.supertonicPreload),
            state: 'waiting-preload',
            completedLines,
            totalLines,
            error: null
          },
          message: 'Lokaler Sidecar getrennt; der vorhandene Fortschritt wird nach der Verbindung fortgesetzt.'
        }, item.id, item.episodeId);
      } else {
        updateVisibleStatus(completed ? 'complete' : 'error', error);
      }
    },

    publishPreparedEngineAudio(
      item: EpisodeQueueItem,
      payload: BrowserBridgeSubtitlePayload,
      allUnits: EpisodeSpeechRenderUnit[],
      characters: CharacterAnalysis[],
      unit: EpisodeSpeechRenderUnit,
      audio: PreparedAudioPayload,
      engine: 'qwen' | 'supertonic'
    ): void {
      const key = episodeRuntimeKey(item.seriesId, item.episodeId);
      let prepared = preparedEpisodeByKey.get(key);
      if (!prepared || prepared.analysisHash !== item.analysisHash) {
        const speakerByCue = new Map<number, string | null>();
        const groupOwnerByCue = new Map<number, number>();
        const ttsTextByCue = new Map<number, string>();
        const lineByCue = new Map<number, string>();
        for (const renderUnit of allUnits) {
          for (const line of renderUnit.lines) {
            speakerByCue.set(line.cueIndex, renderUnit.speakerId);
            groupOwnerByCue.set(line.cueIndex, renderUnit.cueIndex);
            ttsTextByCue.set(line.cueIndex, renderUnit.ttsText);
            lineByCue.set(line.cueIndex, line.id);
          }
        }
        prepared = {
          payload,
          seriesId: item.seriesId,
          episodeId: item.episodeId,
          analysisHash: item.analysisHash!,
          characters: plainIpcData(characters),
          preparedAudioByCue: new Map(),
          preparedSupertonicAudioByCue: new Map(),
          preparedAudioQualityByCue: new Map(),
          speakerByCue,
          speechGroupOwnerByCue: groupOwnerByCue,
          ttsTextByCue,
          lineByCue
        };
        preparedEpisodeByKey.set(key, prepared);
      }
      if (engine === 'qwen') {
        prepared.preparedAudioByCue.set(unit.cueIndex, audio);
        prepared.preparedAudioQualityByCue.set(unit.cueIndex, 'high');
      } else {
        prepared.preparedSupertonicAudioByCue.set(unit.cueIndex, audio);
        if (!prepared.preparedAudioByCue.has(unit.cueIndex)) {
          prepared.preparedAudioByCue.set(unit.cueIndex, audio);
          prepared.preparedAudioQualityByCue.set(unit.cueIndex, 'fallback');
        }
      }
      this.activatePreparedRuntime(prepared);
    },

    async updateEpisodePipeline(
      id: string,
      pipeline: EpisodePipeline,
      jobId: string,
      patch: EpisodePipelineUpdate
    ): Promise<EpisodeQueueItem | null> {
      await preparationPersistenceByQueueId.get(id)?.catch(() => undefined);
      const updated = await window.anivox.invoke('episode-queue:update-pipeline', id, pipeline, jobId, plainIpcData(patch));
      if (!updated) return null;
      const index = this.episodeQueueItems.findIndex((item) => item.id === id);
      if (index >= 0) this.episodeQueueItems[index] = updated;
      else this.episodeQueueItems.push(updated);
      return updated;
    },

    async updateQueuedEpisode(id: string, patch: EpisodeQueueUpdate): Promise<void> {
      await preparationPersistenceByQueueId.get(id)?.catch(() => undefined);
      const updated = await window.anivox.invoke('episode-queue:update', id, plainIpcData(patch));
      if (!updated) return;
      const index = this.episodeQueueItems.findIndex((item) => item.id === id);
      if (index >= 0) this.episodeQueueItems[index] = updated;
      else this.episodeQueueItems.push(updated);
    },

    async deleteQueuedEpisode(id: string): Promise<void> {
      const item = this.episodeQueueItems.find((candidate) => candidate.id === id);
      episodeQueueWorkerPauseRequested = true;
      try {
        await preparationPersistenceByQueueId.get(id)?.catch(() => undefined);
        preparationPersistenceByQueueId.delete(id);
        const deletingActiveWorkerItem = episodeQueueWorkerItemId === id;
        const deletingQwenWorkerItem = qwenWorkerItemId === id;
        const deletingSupertonicWorkerItem = supertonicWorkerItemId === id;
        if (deletingActiveWorkerItem) {
          episodePreparationGeneration += 1;
        }
        if (deletingQwenWorkerItem) qwenWorkerGeneration += 1;
        if (deletingSupertonicWorkerItem) supertonicWorkerGeneration += 1;
        const deleted = await window.anivox.invoke('episode-queue:delete', id);
        if (!deleted) return;
        this.episodeQueueItems = this.episodeQueueItems.filter((candidate) => candidate.id !== id);
        if (item) {
          delete this.animeEpisodeRuntime[episodeRuntimeKey(item.seriesId, item.episodeId)];
          preparedEpisodeByKey.delete(episodeRuntimeKey(item.seriesId, item.episodeId));
        }
        if (item && currentPreparedEpisode?.seriesId === item.seriesId && currentPreparedEpisode.episodeId === item.episodeId) {
          this.clearActivePreparedRuntime();
          this.episodeAnalysisDebug = null;
          this.setActiveSeriesPreparation({
            ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel),
            animeTitle: this.activeProfile.seriesName ?? this.activeProfile.name,
            message: 'Gespeicherte Folge wurde gelöscht.'
          });
        }
        if (item && (deletingActiveWorkerItem || deletingQwenWorkerItem || deletingSupertonicWorkerItem)) {
          // The queued item is already gone from the UI and queue file. A
          // non-cancellable Luna/sidecar operation may complete afterwards;
          // remove any late analysis or manifest it managed to write once its
          // generation has observed the cancellation.
          void (async () => {
            while (
              (episodeQueueWorkerRunning && episodeQueueWorkerItemId === id) ||
              (qwenWorkerRunning && qwenWorkerItemId === id) ||
              (supertonicWorkerRunning && supertonicWorkerItemId === id)
            ) {
              await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
            }
            await window.anivox.invoke('episode:delete-data', item.seriesId, item.episodeId);
          })().catch((error: unknown) => {
            if (this.activeProfile.seriesId === item.seriesId) {
              this.lastError = `Gelöschte Episodendaten konnten nicht vollständig bereinigt werden: ${error instanceof Error ? error.message : String(error)}`;
            }
          });
        }
      } finally {
        episodeQueueWorkerPauseRequested = false;
        void this.runEpisodeQueue();
      }
    },

    async retryQueuedEpisode(id: string): Promise<void> {
      const item = this.episodeQueueItems.find((candidate) => candidate.id === id);
      const failedPipelines = item
        ? (['analysis', 'qwen', 'supertonic'] as const).filter((pipeline) => item.pipelines[pipeline].state === 'failed')
        : [];
      if (failedPipelines.length > 0) await window.anivox.invoke('episode-queue:reset-pipelines', id, failedPipelines, true);
      const preparationStatus = item ? {
        ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Warte auf erneute Verarbeitung.'),
        animeTitle: item.animeName,
        episodeLabel: item.episodeNumber ?? item.episodeTitle ?? item.episodeId
      } : null;
      if (item && preparationStatus) this.setSeriesPreparation(item.seriesId, preparationStatus, item.id, item.episodeId);
      await this.updateQueuedEpisode(id, { status: 'waiting', error: null, preparationStatus });
      void this.runEpisodeQueue();
    },

    async regenerateQueuedEpisodeAudio(id: string): Promise<void> {
      const item = this.episodeQueueItems.find((candidate) => candidate.id === id);
      if (!item?.analysisHash || item.status === 'processing') return;
      await window.anivox.invoke('episode:delete-audio', item.seriesId, item.episodeId, item.analysisHash);
      const resetItem = await window.anivox.invoke('episode-queue:reset-pipelines', id, ['qwen', 'supertonic']);
      if (resetItem) {
        const resetIndex = this.episodeQueueItems.findIndex((candidate) => candidate.id === id);
        if (resetIndex >= 0) this.episodeQueueItems[resetIndex] = resetItem;
      }
      if (currentPreparedEpisode?.seriesId === item.seriesId && currentPreparedEpisode.episodeId === item.episodeId) {
        preparedEpisodeByKey.delete(episodeRuntimeKey(item.seriesId, item.episodeId));
        this.clearActivePreparedRuntime();
      }
      await this.updateQueuedEpisode(id, {
        status: 'waiting',
        processedSubtitles: 0,
        progress: 0,
        error: null,
        lastProcessedAt: null,
        preparationStatus: {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Warte auf erneutes Audio-Preloading.'),
          animeTitle: item.animeName,
          episodeLabel: item.episodeNumber ?? item.episodeTitle ?? item.episodeId
        }
      });
      void this.runEpisodeQueue();
    },

    async activateQueuedEpisode(item: EpisodeQueueItem, payload: BrowserBridgeSubtitlePayload): Promise<void> {
      if (
        !item.analysis ||
        !item.analysisHash ||
        episodeIdFromPlayback(payload.playbackInfo) !== item.episodeId ||
        this.activeProfile.seriesId !== item.seriesId ||
        this.activeEpisodeBySeries[item.seriesId] !== item.episodeId
      ) return;
      const profile = this.settings.profiles.find((candidate) => candidate.seriesId === item.seriesId) ?? this.activeProfile;
      const lines = createEpisodeDialogueLines(payload.cues, profile.subtitleSource.crunchyrollStyleFilter)
        .filter((line) => line.text.length > 0);
      const analyses = new Map(item.analysis.lines.map((line) => [line.lineId, line]));
      const renderable = lines.filter((line) => {
        const type = analyses.get(line.id)?.type ?? line.localTypeHint;
        return type === 'dialogue' || type === 'narration' || type === 'unknown';
      });
      const renderUnits = createEpisodeSpeechRenderUnits(renderable, analyses);
      const manifest = await window.anivox.invoke('episode:load-audio-manifest', item.seriesId, item.episodeId, item.analysisHash);
      const indexedAudio = createPreparedAudioIndex(
        renderUnits.map((unit) => ({ id: unit.id, cueIndex: unit.cueIndex, lineCount: unit.lines.length })),
        manifest
      );
      const queuedAudioByCue = indexedAudio.primaryByCue;
      const queuedSupertonicByCue = indexedAudio.supertonicByCue;
      const queuedQualityByCue = indexedAudio.qualityByCue;
      const qwenCompletedLines = indexedAudio.qwenCompletedLines;
      const supertonicCompletedLines = indexedAudio.supertonicCompletedLines;
      const queuedSpeakerByCue = new Map(lines.map((line) => [line.cueIndex, analyses.get(line.id)?.speakerId ?? null]));
      const queuedSpeechGroupOwnerByCue = new Map(
        renderUnits.flatMap((unit) => unit.lines.map((line) => [line.cueIndex, unit.cueIndex] as const))
      );
      const queuedTtsTextByCue = new Map(
        renderUnits.flatMap((unit) => unit.lines.map((line) => [line.cueIndex, unit.ttsText] as const))
      );
      const queuedLineByCue = new Map(lines.map((line) => [line.cueIndex, line.id]));
      this.setSeriesAnalysisDebug(item.seriesId, {
        receivedAt: item.lastProcessedAt ?? item.updatedAt,
        analysisHash: item.analysisHash,
        fromCache: true,
        analysis: item.analysis,
        rawResponseJson: item.analysisResponseJson ?? JSON.stringify(item.analysis, null, 2)
      }, item.episodeId);
      const preparedRuntime: PreparedEpisodeRuntime = {
        payload,
        seriesId: item.seriesId,
        episodeId: item.episodeId,
        analysisHash: item.analysisHash,
        characters: plainIpcData(item.analysis.characters),
        preparedAudioByCue: queuedAudioByCue,
        preparedSupertonicAudioByCue: queuedSupertonicByCue,
        preparedAudioQualityByCue: queuedQualityByCue,
        speakerByCue: queuedSpeakerByCue,
        speechGroupOwnerByCue: queuedSpeechGroupOwnerByCue,
        ttsTextByCue: queuedTtsTextByCue,
        lineByCue: queuedLineByCue
      };
      preparedEpisodeByKey.set(episodeRuntimeKey(item.seriesId, item.episodeId), preparedRuntime);
      this.activatePreparedRuntime(preparedRuntime);

      const qwenTargetLines = this.settings.episodePreparation.qwen.enabled && this.qwenAvailable
        ? qwenTargetLineCount(renderUnits)
        : 0;
      const supertonicTargetLines = this.supertonicAvailable
        ? renderUnits.reduce((total, unit) => total + unit.lines.length, 0)
        : 0;
      const qwenComplete = qwenTargetLines === 0 || qwenCompletedLines >= qwenTargetLines;
      const supertonicComplete = supertonicTargetLines === 0 || supertonicCompletedLines >= supertonicTargetLines;
      const inconsistentPipelines = (['qwen', 'supertonic'] as const).filter((pipeline) =>
        item.pipelines[pipeline].state === 'completed' && !(pipeline === 'qwen' ? qwenComplete : supertonicComplete)
      );
      if (inconsistentPipelines.length > 0) {
        await window.anivox.invoke('episode-queue:reset-pipelines', item.id, inconsistentPipelines);
      }
      const fullyPrepared = qwenComplete && supertonicComplete;
      const preloadRunning = item.pipelines.qwen.state === 'in_progress' || item.pipelines.supertonic.state === 'in_progress';
      const totalDurationMs = lines.reduce((latest, line) => Math.max(latest, line.endMs), 0);
      this.setSeriesPreparation(item.seriesId, {
        ...(item.preparationStatus ?? this.runtimeForSeries(item.seriesId, item.episodeId).preparation),
        state: fullyPrepared ? 'ready' : preloadRunning ? 'rendering' : 'queued',
        subtitleLines: lines.length,
        charactersTotal: item.analysis.characters.length,
        voicesPrepared: item.analysis.characters.length,
        renderedLines: Math.max(qwenCompletedLines, supertonicCompletedLines),
        renderableLines: renderable.length,
        preparedThroughMs: preparedEpisodeThroughMs(renderUnits, queuedAudioByCue, 0, totalDurationMs),
        totalDurationMs,
        progress: renderable.length > 0
          ? Math.round(100 * Math.max(qwenCompletedLines, supertonicCompletedLines) / renderable.length)
          : 100,
        analysisFromCache: true,
        qwenPreload: qwenTargetLines > 0
          ? { state: qwenComplete ? 'complete' : item.pipelines.qwen.state === 'in_progress' || qwenCompletedLines > 0 ? 'running' : 'waiting-preload', completedLines: qwenCompletedLines, totalLines: qwenTargetLines, error: null }
          : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
        supertonicPreload: supertonicTargetLines > 0
          ? { state: supertonicComplete ? 'complete' : item.pipelines.supertonic.state === 'in_progress' || supertonicCompletedLines > 0 ? 'running' : 'waiting-preload', completedLines: supertonicCompletedLines, totalLines: supertonicTargetLines, error: null }
          : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
        message: fullyPrepared
          ? 'Episode ist vollständig aus dem persistenten Audio-Cache bereit.'
          : 'Vorhandenes Audio wurde geladen; fehlende Segmente werden fortgesetzt.'
      }, item.id, item.episodeId);
      if (!fullyPrepared) {
        await this.updateQueuedEpisode(item.id, { status: 'waiting', error: null });
        void this.runEpisodeQueue();
      }
    },

    async handleBrowserPlayerState(payload: BrowserBridgePlayerStatePayload): Promise<void> {
      const loadedEpisodeId = this.browserBridge.playbackInfo
        ? episodeIdFromPlayback(this.browserBridge.playbackInfo)
        : undefined;
      if (payload.episodeId && loadedEpisodeId && payload.episodeId !== loadedEpisodeId) {
        // Crunchyroll changed its SPA route before the new ASS response arrived.
        // Stop using the old episode immediately; the definitive anime profile
        // is selected once the matching subtitle payload is available.
        detectedBrowserSeriesName = undefined;
        this.browserBridge = {
          ...this.browserBridge,
          provider: payload.provider,
          playbackInfo: undefined,
          cues: [],
          currentCueIndex: -1,
          currentCue: undefined,
          playerState: payload.playerState,
          playerStateReceivedAtMs: payload.receivedAtMs,
          playerEvent: payload.event
        };
        cuePlaybackTracker.setCues([]);
        cuePlaybackInFlight.clear();
        crunchyrollSyncGeneration += 1;
        this.clearActivePreparedRuntime();
        this.episodePreparation = {
          ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, `Neue Folge ${payload.episodeId} erkannt; Untertitel werden geladen.`),
          animeTitle: null,
          episodeLabel: payload.episodeId,
          tokenUsage: this.openAiTokenUsage
        };
        this.episodeAnalysisDebug = null;
        if (manualVoiceTestsInFlight === 0) await this.stopTts();
        return;
      }
      const detectedSeriesName = detectedBrowserSeriesName;
      if (
        detectedSeriesName &&
        this.activeProfile.seriesId !== animeSeriesId(detectedSeriesName)
      ) {
        const settings = await window.anivox.invoke(
          'anime-profile:ensure',
          detectedSeriesName,
          animeSeriesId(detectedSeriesName)
        );
        await this.applyProfileSettings(settings);
      }
      this.browserBridge = {
        ...this.browserBridge,
        provider: payload.provider,
        playerState: payload.playerState,
        playerStateReceivedAtMs: payload.receivedAtMs,
        playerEvent: payload.event
      };
      cuePlaybackTracker.observePlayerState(payload.playerState, payload.event);

      const playerKey = `${payload.event}:${Math.floor(payload.playerState.currentTime * 4)}:${payload.playerState.paused}`;
      if (playerKey !== lastTtsDiagnosticPlayerKey && payload.event !== 'timeupdate') {
        lastTtsDiagnosticPlayerKey = playerKey;
        this.recordTtsDiagnostic('player', 'Playerstatus empfangen.', {
          event: payload.event,
          timeSeconds: payload.playerState.currentTime,
          paused: payload.playerState.paused
        });
      }

      if (payload.event === 'loadedmetadata') {
        crunchyrollSyncGeneration += 1;
        if (manualVoiceTestsInFlight === 0) {
          await this.stopTts();
        }
      }

      if (payload.event === 'seeking' && this.settings.episodePreparation.enabled) {
        crunchyrollSyncGeneration += 1;
        if (manualVoiceTestsInFlight === 0) await this.stopTts();
        return;
      }

      if (shouldStopTtsForPlayerState(payload.playerState, payload.event)) {
        // Crunchyroll emits a timeupdate roughly every 150 ms while paused. A
        // stop on every event used to repeatedly empty the FIFO and drown the
        // diagnostics in `stopped` events. Stop once per pause/seek transition.
        const stopState = payload.playerState.paused ? 'paused' : payload.event === 'seeked' ? 'seeked' : 'pause';
        if (stopState !== lastTtsStopPlayerState) {
          lastTtsStopPlayerState = stopState;
          crunchyrollSyncGeneration += 1;
          if (manualVoiceTestsInFlight === 0) {
            await this.stopTts();
          }
        }
        if (payload.playerState.paused || payload.event === 'pause' || payload.event === 'seeking') {
          if (payload.playerState.paused || payload.event === 'pause') {
            cuePlaybackTracker.release(this.browserBridge.currentCueIndex);
          }
          return;
        }
      }
      lastTtsStopPlayerState = '';

      if (!this.running || this.paused || this.effectiveSubtitleSource !== 'crunchyroll') {
        if (payload.event !== 'timeupdate') {
          this.recordTtsDiagnostic('cue-gated', 'Cue-Verarbeitung ist derzeit gesperrt.', {
            running: this.running,
            paused: this.paused,
            source: this.effectiveSubtitleSource
          });
        }
        return;
      }

      const mediaTimeMs = secondsToMilliseconds(payload.playerState.currentTime);
      const displayCueIndex = findCueIndexAt(this.browserBridge.cues, mediaTimeMs);
      this.browserBridge.currentCueIndex = displayCueIndex;

      if (displayCueIndex < 0) {
        this.browserBridge.currentCue = undefined;
      }

      const displayCue = displayCueIndex >= 0 ? this.browserBridge.cues[displayCueIndex] : undefined;
      if (displayCue) {
        const displayDebugRow = createSubtitleCueDebugRow(displayCue, displayCueIndex, this.activeProfile.subtitleSource.crunchyrollStyleFilter);
        this.browserBridge.currentCue = displayDebugRow;
        this.recordSubtitleDebugRow(displayDebugRow);
        this.rawSubtitle = displayCue.text;
        this.normalizedSubtitle = displayDebugRow.cleanedText;
        this.ocrConfidence = 1;
      }

      const cueIndex = findCueIndexForTts(
        this.browserBridge.cues,
        mediaTimeMs,
        this.settings.ttsTimingOffsetMs
      );
      if (cueIndex < 0) {
        return;
      }

      const cue = this.browserBridge.cues[cueIndex];
      if (!cue) return;
      const debugRow = createSubtitleCueDebugRow(cue, cueIndex, this.activeProfile.subtitleSource.crunchyrollStyleFilter);

      if (!debugRow.spoken) {
        this.debug.duplicateDetected = false;
        this.recordTtsDiagnostic('cue-filtered', 'Aktiver Cue wurde vom Untertitelfilter nicht gesprochen.', {
          cueIndex,
          text: debugRow.cleanedText
        });
        return;
      }

      // Bei einer mehrteiligen KI-Sprechgruppe wird die zusammengeführte
      // Sprachausgabe nur am ersten Cue gestartet. Die Folge-Cues bleiben für
      // die Anzeige sichtbar. Falls AniVox den Gruppenanfang verpasst hat,
      // muss der aktuell sichtbare Cue trotzdem als Echtzeit-Fallback laufen.
      const speechGroupOwnerCue = episodeSpeechGroupOwnerByCue.get(cueIndex);
      if (
        speechGroupOwnerCue !== undefined &&
        speechGroupOwnerCue !== cueIndex &&
        (cuePlaybackTracker.wasSpoken(speechGroupOwnerCue) || cuePlaybackInFlight.has(speechGroupOwnerCue))
      ) {
        this.debug.duplicateDetected = true;
        this.recordTtsDiagnostic('cue-group-suppressed', 'Cue gehört zu einer bereits angenommenen Sprechgruppe.', {
          cueIndex,
          ownerCueIndex: speechGroupOwnerCue
        });
        return;
      }

      if (!cuePlaybackTracker.shouldSpeak(cueIndex) || cuePlaybackInFlight.has(cueIndex)) {
        this.debug.duplicateDetected = true;
        this.recordTtsDiagnostic('cue-skipped', 'Cue war bereits gesprochen oder noch in Bearbeitung.', {
          cueIndex,
          spoken: cuePlaybackTracker.wasSpoken(cueIndex),
          inFlight: cuePlaybackInFlight.has(cueIndex)
        });
        return;
      }

      cuePlaybackInFlight.add(cueIndex);
      this.recordTtsDiagnostic('cue-dispatch', 'Aktiver Cue wird an die TTS-Routinglogik übergeben.', {
        cueIndex,
        text: debugRow.cleanedText,
        prepared: preparedAudioByCue.has(cueIndex),
        sidecarConnected: Boolean(sidecarClient?.connected)
      });
      this.debug.duplicateDetected = false;
      const generation = crunchyrollSyncGeneration;
      void this.speakCrunchyrollCue(cue, cueIndex, debugRow, payload, generation)
        .then((accepted) => {
          if (accepted) cuePlaybackTracker.markSpoken(cueIndex);
          else cuePlaybackTracker.release(cueIndex);
          this.recordTtsDiagnostic('cue-result', accepted ? 'Cue wurde zur Wiedergabe angenommen.' : 'Cue wurde nicht angenommen und wieder freigegeben.', {
            cueIndex,
            accepted
          });
        })
        .catch((error: unknown) => {
          cuePlaybackTracker.release(cueIndex);
          this.lastError = error instanceof Error ? error.message : String(error);
          this.liveTts.status = 'error';
          this.liveTts.error = this.lastError;
          this.recordTtsDiagnostic('cue-error', 'Cue-Verarbeitung ist mit einem Fehler abgebrochen.', {
            cueIndex,
            error: this.lastError
          });
        })
        .finally(() => cuePlaybackInFlight.delete(cueIndex));
    },

    async prepareEpisode(
      payload: BrowserBridgeSubtitlePayload,
      generation: number,
      allowLowQuota = false,
      queueItemId?: string,
      analysisOnly = false
    ): Promise<void> {
      const playback = payload.playbackInfo;
      const queueItem = queueItemId ? this.episodeQueueItems.find((item) => item.id === queueItemId) : undefined;
      const seriesName = playback.seriesName?.trim() || queueItem?.animeName.trim()
        || this.activeProfile.seriesName?.trim() || this.activeProfile.name.trim() || 'Unbekannte Serie';
      const seriesId = queueItem?.seriesId ?? animeSeriesId(seriesName);
      const episodeId = queueItem?.episodeId ?? episodeIdFromPlayback(playback);
      // The accessors below deliberately retain this job's series/episode ownership
      // while profile switches happen around asynchronous analysis and TTS calls.
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const store = this;
      const runtime = {
        get episodePreparation(): EpisodePreparationStatus {
          return store.runtimeForSeries(seriesId, episodeId).preparation;
        },
        set episodePreparation(status: EpisodePreparationStatus) {
          store.setSeriesPreparation(seriesId, status, queueItemId, episodeId);
        },
        set episodeAnalysisDebug(debug: EpisodeAnalysisDebug | null) {
          store.setSeriesAnalysisDebug(seriesId, debug, episodeId);
        }
      };
      if (!this.settings.episodePreparation.enabled) {
        runtime.episodePreparation = { ...runtime.episodePreparation, state: 'idle', message: 'Episodenvorbereitung ist deaktiviert.' };
        return;
      }
      const profile = this.settings.profiles.find((candidate) => candidate.seriesId === seriesId) ?? this.activeProfile;
      const lines = createEpisodeDialogueLines(payload.cues, profile.subtitleSource.crunchyrollStyleFilter)
        .filter((line) => line.text.length > 0);
      const subtitleEvidence = createEpisodeSubtitleEvidence(payload, lines);
      let fileName = 'crunchyroll.ass';
      try {
        fileName = new URL(playback.subtitleUrl).pathname.split('/').pop() || fileName;
      } catch {
        // The URL is only metadata; a missing filename must not block local preparation.
      }
      const model = this.settings.episodePreparation.openAiModel;
      const cueDurationMs = lines.reduce((latest, line) => Math.max(latest, line.endMs), 0);
      const playerDurationMs = this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId
        ? Math.round((this.browserBridge.playerState?.duration ?? 0) * 1000)
        : 0;
      const totalDurationMs = Math.max(cueDurationMs, playerDurationMs);
      const preparedForEpisode = new Map<number, PreparedAudioPayload>();
      const supertonicPreparedForEpisode = new Map<number, PreparedAudioPayload>();
      const qualityForEpisode = new Map<number, 'high' | 'fallback'>();
      const speakersForEpisode = new Map<number, string | null>();
      const lineByCueForEpisode = new Map(lines.map((line) => [line.cueIndex, line.id]));
      let speechGroupOwnersForEpisode = new Map<number, number>();
      let ttsTextByCueForEpisode = new Map<number, string>();
      let charactersForEpisode: CharacterAnalysis[] = [];
      let analysisHashForEpisode: string | null = null;
      const bindPreparedAudio = (
        target: Map<number, PreparedAudioPayload>,
        unit: EpisodeSpeechRenderUnit,
        audio: PreparedAudioPayload
      ): void => {
        target.set(unit.cueIndex, { ...audio, speakerId: unit.speakerId });
      };
      const publishPlaybackContext = (): void => {
        if (!analysisHashForEpisode) return;
        const preparedRuntime: PreparedEpisodeRuntime = {
          payload,
          seriesId: seriesId,
          episodeId,
          analysisHash: analysisHashForEpisode,
          characters: plainIpcData(charactersForEpisode),
          preparedAudioByCue: new Map(preparedForEpisode),
          preparedSupertonicAudioByCue: new Map(supertonicPreparedForEpisode),
          preparedAudioQualityByCue: new Map(qualityForEpisode),
          speakerByCue: new Map(speakersForEpisode),
          speechGroupOwnerByCue: new Map(speechGroupOwnersForEpisode),
          ttsTextByCue: new Map(ttsTextByCueForEpisode),
          lineByCue: new Map(lineByCueForEpisode)
        };
        preparedEpisodeByKey.set(episodeRuntimeKey(seriesId, episodeId), preparedRuntime);
        if (
          this.activeProfile.seriesId === seriesId &&
          this.activeEpisodeBySeries[seriesId] === episodeId
        ) this.activatePreparedRuntime(preparedRuntime);
      };
      runtime.episodePreparation = {
        state: 'analyzing', subtitleLines: lines.length, charactersTotal: 0, voicesPrepared: 0,
        renderedLines: 0, supertonicRenderedLines: 0, renderableLines: 0, preparedThroughMs: 0, totalDurationMs, progress: 1,
        qwenPreload: {
          state: this.settings.episodePreparation.qwen.enabled && this.qwenAvailable ? 'waiting-analysis' : 'disabled',
          completedLines: 0, totalLines: 0, error: null
        },
        supertonicPreload: {
          state: this.supertonicAvailable ? 'waiting-analysis' : 'disabled',
          completedLines: 0, totalLines: 0, error: null
        },
        analysisStage: 'character-identification', analysisStartedAtMs: Date.now(), analysisPhaseStartedAtMs: Date.now(),
        analysisFromCache: false, model, usage: null,
        phaseUsage: { characterIdentification: null, speakerAssignment: null, total: null },
        phaseCache: { characterIdentification: false, speakerAssignment: false },
        tokenUsage: runtime.episodePreparation.tokenUsage,
        quotaConfirmationRequired: false,
        animeTitle: null,
        episodeLabel: playback.episodeNumber ?? playback.episodeTitle ?? null,
        message: 'Warte auf KI-Analyse …'
      };

      this.recordTtsDiagnostic('episode-analysis-dispatch', 'KI-Analyse wird unmittelbar nach dem Queue-Claim angefordert.', {
        episodeId,
        sidecarConnected: Boolean(sidecarClient?.connected)
      });
      const result = await window.anivox.invoke('episode:analyze', plainIpcData({
        context: {
          seriesId,
          seriesName,
          episodeId,
          episodeNumber: playback.episodeNumber ?? null,
          episodeTitle: playback.episodeTitle ?? null,
          fileName
        },
        lines,
        subtitleLanguage: playback.subtitleLanguage,
        ...(subtitleEvidence ? { subtitleEvidence } : {}),
        model,
        provider: this.settings.episodePreparation.aiProvider,
        reasoning: this.settings.episodePreparation.openAiReasoning,
        aiEnabled: this.settings.episodePreparation.enabled,
        allowLowQuota,
        tokenPolicy: {
          dailyLimit: this.settings.episodePreparation.dailyTokenLimit,
          safetyReserve: this.settings.episodePreparation.openAiSafetyReserve
        }
      }));
      this.openAiTokenUsage = result.tokenUsage;
      // Cancellation may race an API response. Phase caches written by the
      // main process remain reusable, but a superseded renderer job must not
      // publish analysis or errors into queue/runtime state.
      if (generation !== episodePreparationGeneration) return;
      analysisHashForEpisode = result.analysisHash;
      runtime.episodeAnalysisDebug = {
        receivedAt: new Date().toISOString(),
        analysisHash: result.analysisHash,
        fromCache: result.fromCache,
        analysis: result.analysis,
        rawResponseJson: result.rawResponseJson
          ?? (result.analysis ? JSON.stringify(result.analysis, null, 2) : null)
      };
      runtime.episodePreparation = {
        ...runtime.episodePreparation,
        tokenUsage: result.tokenUsage,
        quotaConfirmationRequired: result.requiresQuotaConfirmation,
        animeTitle: result.analysis?.episodeInfo.animeTitle ?? null,
        episodeLabel: result.analysis?.episodeInfo.episodeNumber ?? result.analysis?.episodeInfo.episodeTitle ?? runtime.episodePreparation.episodeLabel,
        usage: result.usage,
        phaseUsage: result.phaseUsage,
        phaseCache: result.phaseCache
      };
      if (queueItemId) {
        await this.updateQueuedEpisode(queueItemId, {
          episodeNumber: queueItem?.episodeNumber ?? payload.playbackInfo.episodeNumber ?? null,
          episodeTitle: queueItem?.episodeTitle ?? payload.playbackInfo.episodeTitle ?? null,
          status: analysisOnly ? 'waiting' : 'processing',
          progress: 5,
          analysisHash: result.analysis ? result.analysisHash : null,
          analysisResponseJson: result.rawResponseJson
            ?? (result.analysis ? JSON.stringify(result.analysis, null, 2) : null),
          analysis: result.analysis,
          error: result.error,
          lastProcessedAt: new Date().toISOString()
        });
      }
      if (result.requiresQuotaConfirmation) {
        pendingQuotaEpisode = payload;
        pendingQuotaQueueItemId = queueItemId;
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          state: 'error',
          qwenPreload: runtime.episodePreparation.qwenPreload.state === 'disabled'
            ? runtime.episodePreparation.qwenPreload
            : { ...runtime.episodePreparation.qwenPreload, state: 'cancelled', error: null },
          supertonicPreload: runtime.episodePreparation.supertonicPreload.state === 'disabled'
            ? runtime.episodePreparation.supertonicPreload
            : { ...runtime.episodePreparation.supertonicPreload, state: 'cancelled', error: null },
          message: result.error ?? 'Vor der Analyse ist eine Bestätigung erforderlich.'
        };
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'error',
            error: runtime.episodePreparation.message,
            lastProcessedAt: new Date().toISOString()
          });
        }
        return;
      }
      pendingQuotaEpisode = undefined;
      pendingQuotaQueueItemId = undefined;
      if (!result.analysis) {
        const message = result.error ?? 'Die KI-Analyse wurde nicht vollständig abgeschlossen.';
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          state: 'error',
          qwenPreload: runtime.episodePreparation.qwenPreload.state === 'disabled'
            ? runtime.episodePreparation.qwenPreload
            : { ...runtime.episodePreparation.qwenPreload, state: 'error', error: message },
          supertonicPreload: runtime.episodePreparation.supertonicPreload.state === 'disabled'
            ? runtime.episodePreparation.supertonicPreload
            : { ...runtime.episodePreparation.supertonicPreload, state: 'error', error: message },
          message
        };
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'error',
            error: message,
            lastProcessedAt: new Date().toISOString()
          });
        }
        return;
      }

      const analyses = new Map<string, LineAnalysis>();
      for (const analysis of result.analysis.lines) analyses.set(analysis.lineId, analysis);
      charactersForEpisode = result.analysis.characters;
      this.setSeriesCharacters(seriesId, result.registry.characters);
      const characters = new Map(charactersForEpisode.map((character) => [character.characterId, character]));
      let preparationWarning = result.warning ?? result.error;
      const renderable = lines.filter((line) => {
        const analysis = analyses.get(line.id) ?? neutralLineAnalysis(line.id, line.localTypeHint);
        speakersForEpisode.set(line.cueIndex, analysis.speakerId);
        return analysis.type === 'dialogue' || analysis.type === 'narration' || analysis.type === 'unknown';
      });
      const renderUnits = createEpisodeSpeechRenderUnits(renderable, analyses);
      if (analysisOnly) {
        const analyzedStatus: EpisodePreparationStatus = {
          ...runtime.episodePreparation,
          state: 'queued',
          charactersTotal: referencedCharacterCount(renderable, analyses),
          renderableLines: renderable.length,
          progress: 5,
          analysisFromCache: result.fromCache,
          qwenPreload: this.settings.episodePreparation.qwen.enabled && this.qwenAvailable
            ? { state: 'waiting-preload', completedLines: 0, totalLines: renderable.length, error: null }
            : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
          supertonicPreload: this.supertonicAvailable
            ? { state: 'waiting-preload', completedLines: 0, totalLines: renderable.length, error: null }
            : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
          message: 'KI-Analyse abgeschlossen; die Folge wartet nur noch auf den lokalen TTS-Preload-Worker.'
        };
        runtime.episodePreparation = analyzedStatus;
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'waiting',
            progress: 5,
            totalSubtitles: renderable.length,
            error: result.warning ?? null,
            preparationStatus: analyzedStatus,
            lastProcessedAt: new Date().toISOString()
          });
        }
        return;
      }
      const isActiveEpisode = this.activeProfile.seriesId === seriesId && this.activeEpisodeBySeries[seriesId] === episodeId;
      const currentPlaybackMs = isActiveEpisode
        ? Math.round((this.browserBridge.playerState?.currentTime ?? 0) * 1000)
        : 0;
      const renderOrder = isActiveEpisode
        ? [...renderUnits].sort((left, right) => {
          const distance = (unit: EpisodeSpeechRenderUnit): number =>
            unit.startMs <= currentPlaybackMs && unit.endMs >= currentPlaybackMs
              ? 0
              : unit.startMs > currentPlaybackMs
                ? unit.startMs - currentPlaybackMs
                : 1_000_000_000 + currentPlaybackMs - unit.endMs;
          return distance(left) - distance(right);
        })
        : renderUnits;
      const preparedThroughForEpisode = (): number => preparedEpisodeThroughMs(
        renderUnits,
        preparedForEpisode,
        isActiveEpisode ? Math.round((this.browserBridge.playerState?.currentTime ?? 0) * 1000) : 0,
        totalDurationMs
      );
      speechGroupOwnersForEpisode = new Map(
        renderUnits.flatMap((unit) => unit.lines.map((line) => [line.cueIndex, unit.cueIndex] as const))
      );
      ttsTextByCueForEpisode = new Map(
        renderUnits.flatMap((unit) => unit.lines.map((line) => [line.cueIndex, unit.ttsText] as const))
      );
      publishPlaybackContext();
      runtime.episodePreparation = {
        ...runtime.episodePreparation,
        state: 'preparing-voices',
        charactersTotal: referencedCharacterCount(renderable, analyses),
        renderableLines: renderable.length,
        preparedThroughMs: 0,
        totalDurationMs,
        progress: 5,
        analysisFromCache: result.fromCache,
        usage: result.usage,
        phaseUsage: result.phaseUsage,
        phaseCache: result.phaseCache,
        tokenUsage: result.tokenUsage,
        quotaConfirmationRequired: false,
        animeTitle: result.analysis?.episodeInfo.animeTitle ?? null,
        episodeLabel: result.analysis?.episodeInfo.episodeNumber ?? result.analysis?.episodeInfo.episodeTitle ?? runtime.episodePreparation.episodeLabel,
        message: result.error ?? result.warning ?? 'Charakterstimmen werden vorbereitet …'
      };

      if (queueItemId) {
        await this.updateQueuedEpisode(queueItemId, {
          status: 'processing',
          totalSubtitles: renderable.length,
          error: preparationWarning ?? null,
          lastProcessedAt: new Date().toISOString()
        });
      }

      if (!sidecarClient?.connected) {
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          state: 'error',
          qwenPreload: runtime.episodePreparation.qwenPreload.state === 'disabled'
            ? runtime.episodePreparation.qwenPreload
            : { ...runtime.episodePreparation.qwenPreload, state: 'error', error: 'Sidecar nicht verbunden.' },
          supertonicPreload: runtime.episodePreparation.supertonicPreload.state === 'disabled'
            ? runtime.episodePreparation.supertonicPreload
            : { ...runtime.episodePreparation.supertonicPreload, state: 'error', error: 'Sidecar nicht verbunden.' },
          message: result.error ?? 'Analyse ist gespeichert; der Sidecar ist für das lokale Vorab-Rendern noch nicht verbunden.'
        };
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'waiting',
            error: runtime.episodePreparation.message,
            lastProcessedAt: new Date().toISOString()
          });
        }
        return;
      }

      const loadedManifest = await window.anivox.invoke(
        'episode:load-audio-manifest', seriesId, episodeId, result.analysisHash
      );
      const manifest = loadedManifest?.schemaVersion === EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION
        ? loadedManifest
        : null;
      const manifestLinesById = new Map<string, EpisodeAudioManifest['lines'][number]>(
        (manifest?.lines ?? []).map((entry) => [entry.lineId, entry])
      );
      if (generation !== episodePreparationGeneration) return;
      const referencedIds = new Set(renderable.map((line) => analyses.get(line.id)?.speakerId).filter((id): id is string => Boolean(id)));
      const qwenSettings = this.qwenAvailable
        ? this.settings.episodePreparation.qwen
        : { ...this.settings.episodePreparation.qwen, enabled: false };
      const qwenTargetLines = qwenSettings.enabled
        ? qwenTargetLineCount(renderUnits)
        : 0;
      const supertonicTargetLines = this.supertonicAvailable
        ? renderUnits.reduce((total, unit) => total + unit.lines.length, 0)
        : 0;
      let supertonicRenderedLines = renderUnits.reduce(
        (total, unit) => total + (manifestLinesById.get(unit.id)?.supertonic ? unit.lines.length : 0),
        0
      );
      const cachedQwenLines = renderUnits.reduce(
        (total, unit) => total + (manifestLinesById.get(unit.id)?.qwen ? unit.lines.length : 0),
        0
      );
      runtime.episodePreparation = {
        ...runtime.episodePreparation,
        qwenPreload: qwenTargetLines > 0
          ? { state: 'running', completedLines: cachedQwenLines, totalLines: qwenTargetLines, error: null }
          : { state: 'disabled', completedLines: 0, totalLines: 0, error: null },
        supertonicPreload: supertonicTargetLines > 0
          ? { state: 'running', completedLines: supertonicRenderedLines, totalLines: supertonicTargetLines, error: null }
          : { state: 'disabled', completedLines: 0, totalLines: 0, error: null }
      };
      let supertonicFailedLines = 0;
      const supertonicPayloadFor = (unit: EpisodeSpeechRenderUnit) => {
        const analyzedCharacter = unit.speakerId ? characters.get(unit.speakerId) : undefined;
        const pace = unit.analysis.performance.pace === 'fast' ? 1.08 : unit.analysis.performance.pace === 'slow' ? 0.94 : 1;
        return {
          seriesId, text: unit.ttsText, language: 'German' as const,
          speakerId: unit.speakerId, character: analyzedCharacter ? plainIpcData(analyzedCharacter) : null,
          performance: plainIpcData(unit.analysis.performance), qwen: plainIpcData({ ...this.settings.episodePreparation.qwen, enabled: false }),
          fallbackVoiceId: deterministicFallbackVoice(analyzedCharacter, profile),
          supertonicVoiceId: selectSupertonicVoice(analyzedCharacter, unit.speakerId ?? undefined),
          speed: Math.min(1.6, Math.max(0.8, speechSpeedForProfile(unit.ttsText, profile) * pace)),
          availableDurationMs: unit.endMs - unit.startMs
        };
      };
      const startSupertonicPreloader = async (): Promise<void> => {
        if (!this.supertonicAvailable) return;
        // One background worker keeps Supertonic's single shared runtime warm
        // without sending hundreds of simultaneous requests to the sidecar.
        try {
          for (const unit of renderOrder) {
            if (generation !== episodePreparationGeneration) return;
            const cached = manifestLinesById.get(unit.id)?.supertonic;
            if (cached) {
              bindPreparedAudio(supertonicPreparedForEpisode, unit, cached);
              publishPlaybackContext();
              continue;
            }
            if (!sidecarClient?.connected) {
              supertonicFailedLines += supertonicTargetLines - supertonicRenderedLines - supertonicFailedLines;
              break;
            }
            const audio = await sidecarClient.prerenderSupertonic(supertonicPayloadFor(unit));
            if (generation !== episodePreparationGeneration) return;
            if (audio) {
              // A successful Supertonic response becomes available to the
              // active player immediately. Do not wait for the remaining
              // background jobs before publishing this individual render job.
              bindPreparedAudio(supertonicPreparedForEpisode, unit, audio);
              supertonicRenderedLines += unit.lines.length;
              const persisted = await window.anivox.invoke(
                'episode:update-audio-manifest-line', seriesId, episodeId, result.analysisHash,
                unit.id, 'supertonic', plainIpcData({ ...audio, speakerId: unit.speakerId })
              );
              const persistedLine = persisted?.lines.find((entry) => entry.lineId === unit.id);
              if (persistedLine) manifestLinesById.set(unit.id, persistedLine);
            } else {
              supertonicFailedLines += unit.lines.length;
            }
            publishPlaybackContext();
            runtime.episodePreparation = {
              ...runtime.episodePreparation,
              supertonicRenderedLines,
              supertonicPreload: {
                state: supertonicFailedLines > 0 ? 'error' : 'running',
                completedLines: supertonicRenderedLines + supertonicFailedLines,
                totalLines: supertonicTargetLines,
                error: supertonicFailedLines > 0 ? `${supertonicFailedLines} Zeilen konnten nicht vorbereitet werden.` : null
              },
              message: `Qwen/Fallback: ${runtime.episodePreparation.renderedLines} / ${renderable.length} · Supertonic 3: ${supertonicRenderedLines} / ${supertonicTargetLines}`
            };
          }
          runtime.episodePreparation = {
            ...runtime.episodePreparation,
            supertonicPreload: {
              state: supertonicFailedLines > 0 ? 'error' : 'complete',
              completedLines: supertonicRenderedLines + supertonicFailedLines,
              totalLines: supertonicTargetLines,
              error: supertonicFailedLines > 0 ? `${supertonicFailedLines} Zeilen konnten nicht vorbereitet werden.` : null
            }
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          supertonicFailedLines = Math.max(supertonicFailedLines, supertonicTargetLines - supertonicRenderedLines);
          runtime.episodePreparation = {
            ...runtime.episodePreparation,
            supertonicPreload: {
              state: 'error',
              completedLines: supertonicRenderedLines + supertonicFailedLines,
              totalLines: supertonicTargetLines,
              error: message
            }
          };
        }
      };
      const supertonicPreloadPromise = startSupertonicPreloader();
      const finishParallelPreloaderIfCancelled = async (): Promise<boolean> => {
        if (generation === episodePreparationGeneration) return false;
        await supertonicPreloadPromise;
        return true;
      };
      const manifestIsComplete = renderUnits.every((unit) => {
        const entry = manifestLinesById.get(unit.id);
        const qwenDone = !qwenSettings.enabled || Boolean(entry?.qwen);
        const supertonicDone = !this.supertonicAvailable || Boolean(entry?.supertonic);
        return qwenDone && supertonicDone;
      });
      if (result.fromCache && manifest && manifestIsComplete) {
        const unitByLine = new Map(renderUnits.map((unit) => [unit.id, unit]));
        let cachedQwenLines = 0;
        for (const entry of manifest.lines) {
          const unit = unitByLine.get(entry.lineId);
          if (unit) {
            const preferred = entry.qwen ?? entry.supertonic;
            if (preferred) {
              bindPreparedAudio(preparedForEpisode, unit, preferred);
              qualityForEpisode.set(unit.cueIndex, entry.qwen ? 'high' : 'fallback');
            }
            if (entry.supertonic) bindPreparedAudio(supertonicPreparedForEpisode, unit, entry.supertonic);
            if (qwenSettings.enabled && entry.qwen) {
              cachedQwenLines += unit.lines.length;
            }
          }
        }
        publishPlaybackContext();
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          renderedLines: renderable.length,
          qwenPreload: qwenTargetLines > 0
            ? {
                state: cachedQwenLines === qwenTargetLines ? 'complete' : 'error',
                completedLines: qwenTargetLines,
                totalLines: qwenTargetLines,
                error: cachedQwenLines === qwenTargetLines ? null : 'Nicht alle HQ-Zeilen liegen im Cache.'
              }
            : runtime.episodePreparation.qwenPreload
        };
        await supertonicPreloadPromise;
        if (generation !== episodePreparationGeneration) return;
        if (runtime.episodePreparation.supertonicPreload.error) {
          preparationWarning = [preparationWarning, `Supertonic-Preloader: ${runtime.episodePreparation.supertonicPreload.error}`]
            .filter(Boolean).join(' ');
        }
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          state: 'ready',
          voicesPrepared: referencedCharacterCount(renderable, analyses),
          renderedLines: renderable.length,
          preparedThroughMs: totalDurationMs,
          totalDurationMs,
          progress: 100,
          message: preparationWarning
            ? `Bereit aus Audio-Cache. ${preparationWarning}`
            : 'Episode ist aus dem Audio-Cache bereit.'
        };
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'ready',
            processedSubtitles: renderable.length,
            totalSubtitles: renderable.length,
            progress: 100,
            error: preparationWarning ?? null,
            lastProcessedAt: new Date().toISOString()
          });
        }
        return;
      }

      const attemptedQwenCharacters = new Set<string>();
      const preparedQwenCharacters = new Set<string>();
      const failedQwenCharacters = new Set<string>();
      let renderedLines = 0;
      let qwenProcessedLines = 0;
      let qwenFailedLines = 0;
      if (await finishParallelPreloaderIfCancelled()) return;

      runtime.episodePreparation = { ...runtime.episodePreparation, state: 'rendering', message: 'Sprachausgabe wird lokal vorgerendert …' };
      // Bereits gespeicherte Zeilen werden sofort verfügbar gemacht.
      for (const entry of manifest?.lines ?? []) {
        const unit = renderUnits.find((candidate) => candidate.id === entry.lineId);
        if (!unit) continue;
        if (entry.supertonic) {
          bindPreparedAudio(supertonicPreparedForEpisode, unit, entry.supertonic);
          if (!entry.qwen) {
            bindPreparedAudio(preparedForEpisode, unit, entry.supertonic);
            qualityForEpisode.set(unit.cueIndex, 'fallback');
          }
        }
        if (entry.qwen) {
          bindPreparedAudio(preparedForEpisode, unit, entry.qwen);
          qualityForEpisode.set(unit.cueIndex, 'high');
          renderedLines += unit.lines.length;
        }
        if (qwenSettings.enabled && entry.qwen) {
          qwenProcessedLines += unit.lines.length;
        }
      }
      publishPlaybackContext();
      if (queueItemId) {
        await this.updateQueuedEpisode(queueItemId, {
          status: 'processing',
          processedSubtitles: renderedLines,
          totalSubtitles: renderable.length,
          progress: Math.round(100 * renderedLines / Math.max(1, renderable.length)),
          lastProcessedAt: new Date().toISOString()
        });
      }
      runtime.episodePreparation = {
        ...runtime.episodePreparation,
        state: 'rendering',
        renderedLines,
        qwenPreload: qwenTargetLines > 0
          ? {
              state: qwenProcessedLines === qwenTargetLines
                ? (qwenFailedLines > 0 ? 'error' : 'complete')
                : 'running',
              completedLines: qwenProcessedLines,
              totalLines: qwenTargetLines,
              error: qwenFailedLines > 0 ? `${qwenFailedLines} HQ-Zeilen verwenden einen Fallback.` : null
            }
          : runtime.episodePreparation.qwenPreload,
        preparedThroughMs: preparedThroughForEpisode(),
        totalDurationMs,
        message: `Sprachausgabe: ${formatEpisodeDuration(preparedThroughForEpisode())} / ${formatEpisodeDuration(totalDurationMs)} vorbereitet`
      };
      for (const unit of renderOrder) {
        if (await finishParallelPreloaderIfCancelled()) return;
        const analysis = unit.analysis;
        const analyzedCharacter = unit.speakerId ? characters.get(unit.speakerId) : undefined;
        const qwenVoice = selectQwenVoice(unit.speakerId, characters);
        if (manifestLinesById.get(unit.id)?.qwen) {
          runtime.episodePreparation = {
            ...runtime.episodePreparation,
            renderedLines,
            preparedThroughMs: preparedThroughForEpisode(),
            progress: 20 + Math.round(80 * renderedLines / Math.max(1, renderable.length)),
            message: `Sprachausgabe: ${formatEpisodeDuration(preparedThroughForEpisode())} / ${formatEpisodeDuration(totalDurationMs)} vorbereitet`
          };
          continue;
        }
        let lineQwen = qwenSettings;
        if (qwenSettings.enabled && !attemptedQwenCharacters.has(qwenVoice.voiceId)) {
          attemptedQwenCharacters.add(qwenVoice.voiceId);
          const preparedVoice = await sidecarClient.prepareQwenVoice({
            seriesId,
            character: plainIpcData(qwenVoice.character),
            qwen: plainIpcData(qwenSettings),
            referenceSpeed: profile.ttsSettings.speed
          });
          if (await finishParallelPreloaderIfCancelled()) return;
          if (preparedVoice?.prepared) preparedQwenCharacters.add(qwenVoice.voiceId);
          else failedQwenCharacters.add(qwenVoice.voiceId);
          if (preparedVoice?.error) preparationWarning = `Qwen-Fallback: ${preparedVoice.error}`;
          runtime.episodePreparation = {
            ...runtime.episodePreparation,
            voicesPrepared: preparedQwenCharacters.size,
            message: `Stimme für ${qwenVoice.character.canonicalName ?? qwenVoice.voiceId} wird vorbereitet â€¦`
          };
        }
        if (failedQwenCharacters.has(qwenVoice.voiceId)) {
          lineQwen = { ...qwenSettings, enabled: false };
        }
        const paceFactor = analysis.performance.pace === 'fast' ? 1.08 : analysis.performance.pace === 'slow' ? 0.94 : 1;
        const prepared = await sidecarClient.prerender({
          seriesId,
          text: unit.ttsText,
          language: 'German',
          qwenVoiceId: qwenVoice.voiceId,
          speakerId: unit.speakerId,
          character: plainIpcData(qwenVoice.character),
          performance: plainIpcData(analysis.performance),
          qwen: plainIpcData(lineQwen),
          fallbackVoiceId: deterministicFallbackVoice(analyzedCharacter, profile),
          supertonicVoiceId: selectSupertonicVoice(analyzedCharacter, unit.speakerId ?? undefined),
          speed: Math.min(1.6, Math.max(0.8, speechSpeedForProfile(unit.ttsText, profile) * paceFactor)),
          referenceSpeed: profile.ttsSettings.speed,
          availableDurationMs: unit.endMs - unit.startMs
        });
        if (await finishParallelPreloaderIfCancelled()) return;
        if (prepared?.engine === 'qwen') {
          const bound = { ...prepared, speakerId: unit.speakerId };
          bindPreparedAudio(preparedForEpisode, unit, bound);
          qualityForEpisode.set(unit.cueIndex, 'high');
          const persisted = await window.anivox.invoke(
            'episode:update-audio-manifest-line', seriesId, episodeId, result.analysisHash,
            unit.id, 'qwen', plainIpcData(bound)
          );
          const persistedLine = persisted?.lines.find((entry) => entry.lineId === unit.id);
          if (persistedLine) manifestLinesById.set(unit.id, persistedLine);
          if (prepared.timingWarning) console.warn(`[episode-preparation] ${unit.id}: ${prepared.timingWarning}`);
          if (prepared.fallbackReason && !preparationWarning) preparationWarning = `Qwen-Fallback: ${prepared.fallbackReason}`;
          publishPlaybackContext();
        }
        if (qwenSettings.enabled) {
          qwenProcessedLines += unit.lines.length;
          if (prepared?.engine !== 'qwen') qwenFailedLines += unit.lines.length;
        }
        renderedLines += prepared?.engine === 'qwen' ? unit.lines.length : 0;
        const preparedThroughMs = preparedThroughForEpisode();
        runtime.episodePreparation = {
          ...runtime.episodePreparation,
          renderedLines,
          qwenPreload: qwenTargetLines > 0
            ? {
                state: qwenProcessedLines === qwenTargetLines
                  ? (qwenFailedLines > 0 ? 'error' : 'complete')
                  : 'running',
                completedLines: qwenProcessedLines,
                totalLines: qwenTargetLines,
                error: qwenFailedLines > 0 ? `${qwenFailedLines} HQ-Zeilen verwenden einen Fallback.` : null
              }
            : runtime.episodePreparation.qwenPreload,
          voicesPrepared: qwenSettings.enabled ? preparedQwenCharacters.size : referencedIds.size,
          preparedThroughMs,
          totalDurationMs,
          progress: 20 + Math.round(80 * renderedLines / Math.max(1, renderable.length)),
          message: `Sprachausgabe: ${formatEpisodeDuration(preparedThroughMs)} / ${formatEpisodeDuration(totalDurationMs)} vorbereitet`
        };
        if (queueItemId) {
          await this.updateQueuedEpisode(queueItemId, {
            status: 'processing',
            processedSubtitles: renderedLines,
            totalSubtitles: renderable.length,
            progress: Math.round(100 * renderedLines / Math.max(1, renderable.length)),
            error: preparationWarning ?? null,
            lastProcessedAt: new Date().toISOString()
          });
        }
      }

      if (qwenFailedLines > 0) {
        preparationWarning = [
          preparationWarning,
          `Qwen-Preloader: ${qwenFailedLines} von ${qwenTargetLines} HQ-Zeilen verwenden einen Fallback.`
        ].filter(Boolean).join(' ');
      }
      if (qwenSettings.enabled) await sidecarClient.releaseQwenVoiceDesign();
      await supertonicPreloadPromise;
      if (generation !== episodePreparationGeneration) return;
      if (runtime.episodePreparation.supertonicPreload.error) {
        preparationWarning = [preparationWarning, `Supertonic-Preloader: ${runtime.episodePreparation.supertonicPreload.error}`]
          .filter(Boolean).join(' ');
      }
      runtime.episodePreparation = {
        ...runtime.episodePreparation,
        state: renderedLines === renderable.length ? 'ready' : 'error',
        voicesPrepared: qwenSettings.enabled ? preparedQwenCharacters.size : referencedIds.size,
        preparedThroughMs: preparedThroughForEpisode(),
        totalDurationMs,
        progress: renderedLines === renderable.length ? 100 : runtime.episodePreparation.progress,
        message: renderedLines === renderable.length
          ? preparationWarning ? `Bereit mit Fallback. ${preparationWarning}` : 'Episode ist bereit.'
          : `Vorbereitung unvollständig: ${renderedLines} / ${renderable.length}`
      };
      publishPlaybackContext();
      if (queueItemId) {
        await this.updateQueuedEpisode(queueItemId, {
          status: renderedLines === renderable.length ? 'ready' : 'error',
          processedSubtitles: renderedLines,
          totalSubtitles: renderable.length,
          progress: Math.round(100 * renderedLines / Math.max(1, renderable.length)),
          error: renderedLines === renderable.length ? preparationWarning ?? null : runtime.episodePreparation.message,
          lastProcessedAt: new Date().toISOString()
        });
      }
    },

    async refreshPreparedCueFromManifest(preparedCueIndex: number): Promise<void> {
      const episode = currentPreparedEpisode;
      const lineId = episodeLineByCue.get(preparedCueIndex);
      if (!episode || !lineId) return;

      const manifest = await window.anivox.invoke(
        'episode:load-audio-manifest',
        episode.seriesId,
        episode.episodeId,
        episode.analysisHash
      );
      // The user may have switched episodes while IPC was reading the file.
      if (
        currentPreparedEpisode?.seriesId !== episode.seriesId ||
        currentPreparedEpisode.episodeId !== episode.episodeId ||
        currentPreparedEpisode.analysisHash !== episode.analysisHash
      ) return;
      const stored = manifest?.lines.find((line) => line.lineId === lineId);
      if (!stored?.qwen && !stored?.supertonic) return;

      const speakerId = episodeSpeakerByCue.get(preparedCueIndex) ?? null;
      const qwen = stored.qwen
        ? { ...stored.qwen, speakerId: stored.qwen.speakerId ?? speakerId }
        : null;
      const supertonic = stored.supertonic
        ? { ...stored.supertonic, speakerId: stored.supertonic.speakerId ?? speakerId }
        : null;
      if (supertonic) preparedSupertonicAudioByCue.set(preparedCueIndex, supertonic);
      if (qwen) preparedAudioByCue.set(preparedCueIndex, qwen);
      else if (supertonic) preparedAudioByCue.set(preparedCueIndex, supertonic);

      const runtime = preparedEpisodeByKey.get(episodeRuntimeKey(episode.seriesId, episode.episodeId));
      if (!runtime || runtime.analysisHash !== episode.analysisHash) return;
      if (supertonic) runtime.preparedSupertonicAudioByCue.set(preparedCueIndex, supertonic);
      if (qwen) {
        runtime.preparedAudioByCue.set(preparedCueIndex, qwen);
        runtime.preparedAudioQualityByCue.set(preparedCueIndex, 'high');
      } else if (supertonic) {
        runtime.preparedAudioByCue.set(preparedCueIndex, supertonic);
        runtime.preparedAudioQualityByCue.set(preparedCueIndex, 'fallback');
      }
    },

    async playPreparedCue(
      cue: SubtitleCue,
      cueIndex: number,
      debugRow: SubtitleCueDebugRow,
      playerPayload: BrowserBridgePlayerStatePayload,
      generation: number
    ): Promise<boolean> {
      const preparedCueIndex = episodeSpeechGroupOwnerByCue.get(cueIndex) ?? cueIndex;
      let primaryPrepared = preparedAudioByCue.get(preparedCueIndex);
      // Manifest entries are committed one segment at a time. Re-check the
      // concrete requested segment on a miss (or while a Supertonic fallback
      // could have been upgraded by Qwen) instead of gating on pipeline state.
      if (!primaryPrepared || (primaryPrepared.engine !== 'qwen' && this.settings.episodePreparation.qwen.enabled)) {
        await this.refreshPreparedCueFromManifest(preparedCueIndex);
        primaryPrepared = preparedAudioByCue.get(preparedCueIndex);
      }
      // Piper entries in the HQ cache are deliberately not selected here:
      // realtime Supertonic gets one chance before Piper becomes the final fallback.
      const prepared = primaryPrepared?.engine === 'qwen'
        ? primaryPrepared
        : primaryPrepared?.engine === 'supertonic'
          ? primaryPrepared
          : preparedSupertonicAudioByCue.get(preparedCueIndex);
      if (!prepared || !sidecarClient?.connected) {
        this.recordTtsDiagnostic('prepared-miss', 'Kein sofort abspielbares HQ-Audio vorhanden; Supertonic-Fallback wird geprüft.', {
          cueIndex,
          prepared: Boolean(prepared),
          sidecarConnected: Boolean(sidecarClient?.connected)
        });
        return false;
      }
      // Prefer the speaker bound to the audio job. The line map remains the
      // compatibility fallback for audio created before that metadata existed.
      const speakerId = prepared.speakerId ?? episodeSpeakerByCue.get(cueIndex) ?? null;
      const character = speakerId ? this.episodeCharacters.find((entry) => entry.characterId === speakerId) : undefined;
      this.setLiveTts(cueIndex, debugRow.cleanedText, speakerId, character, prepared.engine === 'qwen' ? 'Qwen HQ' : prepared.engine === 'supertonic' ? 'Supertonic 3' : 'Piper', prepared.voiceId, 'ready');
      const wavBase64 = await window.anivox.invoke('episode:read-audio', prepared.cacheKey);
      if (
        generation !== crunchyrollSyncGeneration || this.paused || !this.running ||
        this.effectiveSubtitleSource !== 'crunchyroll' || this.browserBridge.playerState?.paused
      ) {
        this.recordTtsDiagnostic('prepared-cancelled', 'Vorbereitetes Audio wurde wegen geändertem Wiedergabestatus verworfen.', { cueIndex });
        return false;
      }
      if (!wavBase64) {
        this.setActiveSeriesPreparation({ ...this.episodePreparation, state: 'error', message: 'Eine vorbereitete WAV-Datei fehlt.' });
        this.recordTtsDiagnostic('prepared-missing-file', 'Der Cache-Eintrag existiert, aber die WAV-Datei konnte nicht gelesen werden.', {
          cueIndex,
          cacheKey: prepared.cacheKey
        });
        return false;
      }
      this.debug.ttsText = debugRow.cleanedText;
      this.debug.ttsVoiceId = prepared.voiceId;
      this.debug.ttsGenerationMs = 0;
      this.runtimeStatus.currentVoiceId = prepared.voiceId;
      this.runtimeStatus.currentSpeakerId = speakerId ?? undefined;
      const acceptedAt = Date.now();
      const cueWallClockMs = mediaTimeToWallClockMs(playerPayload.playerState, playerPayload.receivedAtMs, cue.startMs);
      this.debug.totalLatencyMs = acceptedAt - cueWallClockMs;
      this.detectedSubtitles.unshift({
        rawText: cue.text,
        normalizedText: debugRow.cleanedText,
        confidence: 1,
        capturedAt: cueWallClockMs,
        acceptedAt,
        speakerId: speakerId ?? undefined,
        ttsVoiceId: prepared.voiceId,
        totalLatencyMs: this.debug.totalLatencyMs
      });
      this.detectedSubtitles = this.detectedSubtitles.slice(0, 20);
      try {
        this.recordTtsDiagnostic('prepared-play', 'Vorbereitetes Audio wird an die Wiedergabe gesendet.', {
          cueIndex,
          preparedCueIndex,
          engine: prepared.engine,
          voice: prepared.voiceId
        });
        await sidecarClient.playPreparedAudio(wavBase64, prepared, `prepared-${cueIndex}-${Date.now()}`);
        return true;
      } catch (error) {
        this.setActiveSeriesPreparation({ ...this.episodePreparation, state: 'error', message: 'Vorbereitetes Audio konnte nicht abgespielt werden.' });
        this.lastError = error instanceof Error ? error.message : String(error);
        this.liveTts.status = 'error';
        this.liveTts.error = this.lastError;
        this.recordTtsDiagnostic('prepared-play-error', 'Vorbereitetes Audio konnte nicht abgespielt werden.', {
          cueIndex,
          error: this.lastError
        });
        return false;
      }
    },

    async speakCrunchyrollCue(
      cue: SubtitleCue,
      cueIndex: number,
      debugRow: SubtitleCueDebugRow,
      playerPayload: BrowserBridgePlayerStatePayload,
      generation: number
    ): Promise<boolean> {
      if (await this.playPreparedCue(cue, cueIndex, debugRow, playerPayload, generation)) {
        return true;
      }
      const cueWallClockMs = mediaTimeToWallClockMs(playerPayload.playerState, playerPayload.receivedAtMs, cue.startMs);
      const useAnalyzedSpeaker = this.settings.episodePreparation.enabled;
      const analyzedSpeakerId = episodeSpeakerByCue.get(cueIndex) ?? null;
      const analyzedCharacter = analyzedSpeakerId
        ? this.episodeCharacters.find((candidate) => candidate.characterId === analyzedSpeakerId)
        : undefined;
      const speechGroupOwnerCue = episodeSpeechGroupOwnerByCue.get(cueIndex) ?? cueIndex;
      const analyzedTtsText = episodeTtsTextByCue.get(speechGroupOwnerCue);
      if (
        requiresGermanSubtitleTranslation(this.browserBridge.playbackInfo?.subtitleLanguage) &&
        !analyzedTtsText
      ) {
        this.recordTtsDiagnostic('translation-pending', 'Fremdsprachiger Cue wartet auf seine deutsche KI-Übersetzung.', {
          cueIndex,
          subtitleLanguage: this.browserBridge.playbackInfo?.subtitleLanguage ?? null
        });
        return false;
      }
      const ttsText = analyzedTtsText ?? normalizeTtsText(debugRow.cleanedText);
      const speakerMatch = useAnalyzedSpeaker
        ? { speakerId: analyzedSpeakerId ?? undefined }
        : await this.waitForSpeakerMatch(cueWallClockMs, {
          allowSidecarWindow: true,
          preferSidecarWindow: true
        });

      if (
        generation !== crunchyrollSyncGeneration ||
        this.paused ||
        !this.running ||
        this.effectiveSubtitleSource !== 'crunchyroll' ||
        this.browserBridge.playerState?.paused
      ) {
        this.recordTtsDiagnostic('fallback-cancelled', 'Supertonic-Fallback wurde wegen geändertem Wiedergabestatus nicht gestartet.', { cueIndex });
        return false;
      }

      const client = sidecarClient;
      if (!client?.connected) {
        this.recordTtsDiagnostic('fallback-no-sidecar', 'Supertonic-Fallback kann nicht starten, weil der Sidecar nicht verbunden ist.', { cueIndex });
        return false;
      }

      const speaker = useAnalyzedSpeaker
        ? undefined
        : this.activeProfile.speakers.find((candidate) => candidate.id === speakerMatch.speakerId);
      const voiceId = useAnalyzedSpeaker
        ? deterministicFallbackVoice(analyzedCharacter, this.activeProfile)
        : speaker?.assignedTtsVoiceId ?? this.activeProfile.ttsSettings.defaultVoiceId;
      const speed = this.computeSpeechSpeed(ttsText);
      const ttsStartedAt = Date.now();
      const supertonicVoiceId = selectSupertonicVoice(analyzedCharacter, speakerMatch.speakerId);

      this.recordTtsDiagnostic('supertonic-dispatch', 'Supertonic-3-Auftrag wurde ohne Warten auf Qwen HQ versendet.', {
        cueIndex,
        speaker: speakerMatch.speakerId ?? null,
        voice: supertonicVoiceId,
        speed
      });
      void client.synthesizeRealtimeSupertonic({
        text: ttsText,
        voiceId,
        speed,
        queueMode: 'finish',
        speakerId: speakerMatch.speakerId ?? null,
        character: analyzedCharacter ? plainIpcData(analyzedCharacter) : null,
        supertonicVoiceId
      });
      this.setLiveTts(cueIndex, ttsText, speakerMatch.speakerId ?? null, analyzedCharacter, 'Supertonic 3', supertonicVoiceId, 'generating');
      this.debug.ttsText = ttsText;
      this.debug.ttsVoiceId = supertonicVoiceId;

      const detectedSubtitle: DetectedSubtitle = {
        rawText: cue.text,
        normalizedText: debugRow.cleanedText,
        confidence: 1,
        capturedAt: cueWallClockMs,
        acceptedAt: ttsStartedAt,
        speakerId: speakerMatch.speakerId,
        ttsVoiceId: supertonicVoiceId,
        totalLatencyMs: ttsStartedAt - cueWallClockMs
      };
      this.debug.totalLatencyMs = detectedSubtitle.totalLatencyMs ?? 0;
      this.detectedSubtitles.unshift(detectedSubtitle);
      this.detectedSubtitles = this.detectedSubtitles.slice(0, 20);
      this.runtimeStatus.currentSpeakerId = speakerMatch.speakerId;
      this.runtimeStatus.currentVoiceId = supertonicVoiceId;
      return true;
    },

    setLiveTts(
      cueIndex: number | null,
      text: string,
      speakerId: string | null,
      character: CharacterAnalysis | undefined,
      model: LiveTtsStatus['model'],
      voiceId: string | null,
      status: LiveTtsStatus['status']
    ): void {
      const profile = character?.voiceProfile;
      this.liveTts = {
        cueIndex,
        text,
        speakerId,
        speakerName: character?.canonicalName ?? speakerId ?? 'unbekannt',
        attributes: profile
          ? `${formatGender(profile.gender)} · ${formatApparentAge(profile.apparentAge)} · Tonlage ${formatPitch(profile.pitch)} · ${profile.voiceDescription}`
          : 'unbekannt',
        model,
        voiceId,
        status,
        error: null
      };
    },

    recordSubtitleDebugRow(row: SubtitleCueDebugRow): void {
      const first = this.subtitleDebugRows[0];
      if (first?.key === row.key) {
        this.subtitleDebugRows = [row, ...this.subtitleDebugRows.slice(1)];
        return;
      }

      this.subtitleDebugRows.unshift(row);
      this.subtitleDebugRows = this.subtitleDebugRows.slice(0, 16);
    },

    shouldUseOcrForCurrentRun(): boolean {
      return this.effectiveSubtitleSource === 'ocr';
    },

    async syncCaptureModeToSubtitleSource(): Promise<void> {
      if (!this.running || this.paused) {
        return;
      }

      const shouldUseOcr = this.shouldUseOcrForCurrentRun();
      try {
        if (shouldUseOcr && !this.debug.captureActive) {
          await captureService?.start();
        } else if (!shouldUseOcr && this.debug.captureActive) {
          await captureService?.pause();
        }

        this.debug.captureActive = shouldUseOcr;
        this.debug.ocrActive = shouldUseOcr && this.activeProfile.ocrSettings.enabled;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
      }
    },

    async setSubtitleSourceMode(mode: SubtitleSourceMode): Promise<void> {
      const profile = {
        ...this.activeProfile,
        subtitleSource: {
          ...this.activeProfile.subtitleSource,
          mode
        },
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
      await this.syncCaptureModeToSubtitleSource();
    },

    async updateCrunchyrollStyleFilter(patch: Partial<SubtitleStyleFilterSettings>): Promise<void> {
      const profile = {
        ...this.activeProfile,
        subtitleSource: {
          ...this.activeProfile.subtitleSource,
          crunchyrollStyleFilter: {
            ...this.activeProfile.subtitleSource.crunchyrollStyleFilter,
            ...patch
          }
        },
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      this.refreshCurrentCueDebug();
      await this.saveSettings();
    },

    async updateSpeakerSettings(patch: Partial<AnimeProfile['speakerSettings']>): Promise<void> {
      const profile = {
        ...this.activeProfile,
        speakerSettings: {
          ...this.activeProfile.speakerSettings,
          ...patch
        },
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
    },

    async updateTtsSettings(patch: Partial<AnimeProfile['ttsSettings']>): Promise<void> {
      const profile = {
        ...this.activeProfile,
        ttsSettings: {
          ...this.activeProfile.ttsSettings,
          ...patch
        },
        updatedAt: new Date().toISOString()
      };
      this.settings = replaceActiveProfile(this.settings, profile);
      await this.saveSettings();
    },

    async updateAudioDuckingSettings(patch: Partial<AppSettings['audioDucking']>): Promise<void> {
      this.settings = {
        ...this.settings,
        audioDucking: {
          ...this.settings.audioDucking,
          ...patch,
          volumePercent: normalizeAudioDuckingVolumePercent(
            patch.volumePercent ?? this.settings.audioDucking.volumePercent
          )
        }
      };
      await this.saveSettings();
      sidecarClient?.setAudioDucking(this.settings.audioDucking);
    },

    async updateTtsTimingOffsetMs(value: number): Promise<void> {
      this.settings = {
        ...this.settings,
        ttsTimingOffsetMs: normalizeTtsTimingOffsetMs(value)
      };
      await this.saveSettings();
    },

    refreshCurrentCueDebug(): void {
      const cueIndex = this.browserBridge.currentCueIndex;
      const cue = this.browserBridge.cues[cueIndex];
      if (cueIndex < 0 || !cue) {
        return;
      }

      const row = createSubtitleCueDebugRow(cue, cueIndex, this.activeProfile.subtitleSource.crunchyrollStyleFilter);
      this.browserBridge.currentCue = row;
      this.recordSubtitleDebugRow(row);
    },

    async refreshSources(): Promise<void> {
      this.videoSources = await window.anivox.invoke('sources:list-video');
      this.audioSources = await window.anivox.invoke('sources:list-audio');
      this.displays = await window.anivox.invoke('display:list');
    },

    async start(): Promise<void> {
      if (automaticStartInFlight || (this.running && !this.paused)) {
        return;
      }
      automaticStartInFlight = true;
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
        await this.refreshModelStatus();
        const readinessError = this.validateStartReadiness();
        if (readinessError) {
          this.lastError = readinessError;
          return;
        }

        const shouldUseOcr = this.shouldUseOcrForCurrentRun();
        if (shouldUseOcr) {
          await captureService?.start();
        } else {
          await captureService?.pause();
        }
        this.debug.captureActive = shouldUseOcr;
        this.debug.ocrActive = shouldUseOcr && this.activeProfile.ocrSettings.enabled;
        // Parsed Crunchyroll cues can be spoken before optional loopback
        // speaker analysis has finished initializing.
        this.running = true;
        this.paused = false;
        this.runtimeStatus = {
          ...this.runtimeStatus,
          active: true,
          paused: false
        };
        const audioCaptureStarted = await this.startAudioCapture(status.sidecarPort);
        if (!audioCaptureStarted && shouldUseOcr) {
          throw new Error(this.lastError ?? 'System Loopback konnte nicht gestartet werden.');
        }

        if (audioCaptureStarted) this.lastError = undefined;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        await captureService?.stop();
        await window.anivox.invoke('audio-capture:stop');
        this.debug.captureActive = false;
        this.debug.ocrActive = false;
        this.debug.audioCaptureActive = false;
        this.debug.audioRms = 0;
        this.debug.audioPeak = 0;
        this.debug.selfTtsExclusionActive = false;
        this.running = false;
        this.paused = false;
        if (this.initialized && automaticStartTimer === undefined) {
          automaticStartTimer = window.setTimeout(() => {
            automaticStartTimer = undefined;
            void this.start();
          }, 5_000);
        }
      } finally {
        automaticStartInFlight = false;
      }
    },

    async pause(): Promise<void> {
      await captureService?.pause();
      await window.anivox.invoke('audio-capture:stop');
      await this.stopTts();
      crunchyrollSyncGeneration += 1;
      this.paused = true;
      this.debug.captureActive = false;
      this.debug.ocrActive = false;
      this.debug.audioCaptureActive = false;
      this.debug.audioRms = 0;
      this.debug.audioPeak = 0;
      this.debug.selfTtsExclusionActive = false;
      this.runtimeStatus = {
        ...this.runtimeStatus,
        paused: true
      };
    },

    async stop(): Promise<void> {
      await captureService?.stop();
      await window.anivox.invoke('audio-capture:stop');
      await this.stopTts();
      this.running = false;
      this.paused = false;
      this.debug.captureActive = false;
      this.debug.ocrActive = false;
      this.debug.audioCaptureActive = false;
      this.debug.vadActive = false;
      this.debug.audioBufferMs = 0;
      this.debug.audioRms = 0;
      this.debug.audioPeak = 0;
      this.debug.selfTtsExclusionActive = false;
      crunchyrollSyncGeneration += 1;
      cuePlaybackTracker.reset();
      cuePlaybackInFlight.clear();
      this.runtimeStatus = {
        ...this.runtimeStatus,
        active: false,
        paused: false
      };
      stabilizer?.reset();
      duplicateDetector?.reset();
    },

    async connectSidecar(port: number): Promise<void> {
      if (sidecarReconnectTimer !== undefined) {
        window.clearTimeout(sidecarReconnectTimer);
        sidecarReconnectTimer = undefined;
      }
      if (sidecarClient?.port === port && sidecarClient.connected) {
        return;
      }

      sidecarClient?.close();
      let lastError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const isCurrentClient = () => sidecarClient === client;
        const client = new SidecarClient(port, {
          onConnected: () => {
            if (!isCurrentClient()) {
              return;
            }
          this.sidecarConnected = true;
          if (this.lastError?.includes('Sidecar')) {
            this.lastError = undefined;
          }
          },
          onReady: (payload) => {
            if (!isCurrentClient()) return;
            this.qwenAvailable = payload.capabilities.qwen;
            if (!payload.capabilities.qwen) {
              this.qwenAutomaticBatchSize = null;
              this.qwenBatchDevice = null;
            }
            this.supertonicAvailable = payload.capabilities.supertonic;
            this.audioDuckingAvailable = payload.capabilities.audioDucking;
            this.audioDuckingError = payload.audioDuckingError ?? null;
            this.recordTtsDiagnostic('sidecar-ready', 'Sidecar-Fähigkeiten wurden empfangen.', {
              qwen: payload.capabilities.qwen,
              supertonic: payload.capabilities.supertonic
            });
            void this.resumeAvailableTtsPipelines();
          },
          onDisconnected: () => {
            if (!isCurrentClient()) {
              return;
            }
            this.sidecarConnected = false;
            this.qwenAvailable = false;
            this.qwenAutomaticBatchSize = null;
            this.qwenBatchDevice = null;
            this.supertonicAvailable = false;
            this.audioDuckingAvailable = null;
            this.audioDuckingError = null;
            this.running = false;
            this.debug.audioCaptureActive = false;
            if (this.runtimeStatus.active && this.initialized) {
              sidecarReconnectTimer = window.setTimeout(() => {
                sidecarReconnectTimer = undefined;
                if (this.runtimeStatus.active && sidecarClient === client && !client.connected) {
                  void this.connectSidecar(port).catch((error) => {
                    this.lastError = error instanceof Error ? error.message : String(error);
                  });
                }
              }, 2_000);
            }
          },
          onTtsAudio: (payload) => {
            if (!isCurrentClient()) {
              return;
            }
            this.debug.ttsGenerationMs = payload.generationMs;
            this.liveTts.model = payload.engine === 'qwen' ? 'Qwen HQ' : payload.engine === 'supertonic' ? 'Supertonic 3' : 'Piper';
            this.liveTts.voiceId = payload.voiceId;
            this.liveTts.status = 'ready';
            this.liveTts.error = payload.fallbackReason ?? null;
            this.debug.ttsVoiceId = payload.voiceId;
            this.runtimeStatus.currentVoiceId = payload.voiceId;
            this.recordTtsDiagnostic('tts-audio-ready', 'Sidecar hat TTS-Audio erzeugt.', {
              engine: payload.engine,
              voice: payload.voiceId,
              generationMs: payload.generationMs,
              fallbackReason: payload.fallbackReason ?? null
            });
          },
          onTtsPlaybackStatus: (status) => {
            if (!isCurrentClient()) {
              return;
            }
            this.debug.ttsPlaybackStatus = status;
            if (status === 'generating') this.liveTts.status = 'generating';
            else if (status === 'playing') this.liveTts.status = 'playing';
            else if (status === 'error') this.liveTts.status = 'error';
            else if (status === 'idle' && this.liveTts.status === 'playing') this.liveTts.status = 'ready';
            this.recordTtsDiagnostic('tts-playback', 'TTS-Wiedergabestatus vom Sidecar.', { status });
          },
          onSpeakerDetected: (payload) => {
            if (!isCurrentClient()) {
              return;
            }
            this.debug.currentSpeakerSimilarity = payload.similarity ?? 0;
            this.debug.embeddingCreated = Boolean(payload.embedding?.length);
            this.debug.embeddingDimension = payload.embedding?.length ?? 0;
            this.debug.lastSpeechSegmentStartedAtMs = payload.startedAtMs;
            this.debug.lastSpeechSegmentEndedAtMs = payload.endedAtMs;
            this.debug.lastSpeechSegmentExcluded = false;
            if (this.settings.episodePreparation.enabled && this.effectiveSubtitleSource === 'crunchyroll') {
              return;
            }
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
            if (this.settings.episodePreparation.enabled && this.effectiveSubtitleSource === 'crunchyroll') {
              return;
            }
            this.applyVoiceClass(payload.speakerId, payload.aggregatedClass, payload.aggregatedConfidence);
          },
          onAudioMetrics: (payload) => {
            if (!isCurrentClient()) {
              return;
            }
            this.debug.vadActive = payload.vadActive;
            this.debug.audioBufferMs = payload.audioBufferMs;
            this.debug.audioInputSampleRate = payload.inputSampleRate;
            this.debug.audioInputChannels = payload.inputChannels;
            this.debug.audioInputSamplesPerSecond = payload.inputSamplesPerSecond;
            this.debug.audioRms = payload.rms;
            this.debug.audioPeak = payload.peak;
            this.debug.lastSpeechSegmentStartedAtMs = payload.lastSpeechSegmentStartedAtMs;
            this.debug.lastSpeechSegmentEndedAtMs = payload.lastSpeechSegmentEndedAtMs;
            this.debug.lastSpeechSegmentExcluded = payload.lastSpeechSegmentExcluded;
            this.debug.embeddingCreated = payload.embeddingCreated;
            this.debug.embeddingDimension = payload.embeddingDimension;
            this.debug.postResampleSampleRate = payload.postResampleSampleRate;
            this.debug.postResampleRms = payload.postResampleRms;
            this.debug.postResamplePeak = payload.postResamplePeak;
            this.debug.vadChunksProcessed = payload.vadChunksProcessed;
            this.debug.vadPendingSamples = payload.vadPendingSamples;
            this.debug.vadLastDecision = payload.vadLastDecision;
            this.debug.vadLastProbability = payload.vadLastProbability;
            this.debug.vadThreshold = payload.vadThreshold;
            this.debug.vadLastChunkRms = payload.vadLastChunkRms;
            this.debug.vadLastChunkPeak = payload.vadLastChunkPeak;
            this.debug.vadLastError = payload.vadLastError;
            this.debug.selfTtsExclusionActive = payload.selfTtsExclusionActive;
            this.debug.audioSourceName =
              this.audioSources.find((source) => source.id === payload.sourceId)?.name ?? this.debug.audioSourceName;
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
            this.applyModelStatus(payload);
          },
          onError: (message) => {
            if (!isCurrentClient()) {
              return;
            }
            this.lastError = message;
            if (this.liveTts.status === 'generating' || this.liveTts.status === 'ready') {
              this.liveTts.status = 'error';
              this.liveTts.error = message;
            }
            this.recordTtsDiagnostic('sidecar-error', 'Sidecar hat einen Fehler gemeldet.', { error: message });
          }
        });
        sidecarClient = client;
        try {
          await client.connect();
          client.setAudioDucking(this.settings.audioDucking);
          await this.refreshModelStatus();
          void this.runEpisodeQueue();
          if (this.initialized && this.runtimeStatus.active && !this.paused) {
            void this.start();
          }
          return;
        } catch (error) {
          lastError = error;
          client.close();
          this.sidecarConnected = false;
          if (attempt < 4) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
          }
        }
      }

      throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Sidecar-Verbindung fehlgeschlagen.'));
    },

    applyModelStatus(payload: { models: ModelStatusItem[] }): void {
      this.modelStatus = payload.models;
      const hasPiperVoice = payload.models.some((model) => model.kind === 'piper' && model.installed);
      const hasVad = payload.models.some((model) => model.kind === 'vad' && model.installed);
      const hasSpeaker = payload.models.some((model) => model.kind === 'speaker' && model.installed);
      const hasVoiceClassifier = payload.models.some((model) => model.kind === 'voice-classifier' && model.installed);
      this.runtimeStatus = {
        ...this.runtimeStatus,
        ttsReady: hasPiperVoice || this.supertonicAvailable,
        audioReady: hasVad && hasSpeaker && hasVoiceClassifier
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

    async refreshModelStatus(): Promise<void> {
      const payload = await sidecarClient?.requestModelStatus();
      if (payload) {
        this.applyModelStatus(payload);
      }
    },

    validateStartReadiness(): string | undefined {
      const defaultVoice = this.settings.voices.find((voice) => voice.id === this.activeProfile.ttsSettings.defaultVoiceId);
      if (!this.supertonicAvailable && !defaultVoice?.installed) {
        return `Piper-Stimme fehlt: ${this.activeProfile.ttsSettings.defaultVoiceId}`;
      }

      // ASS cues plus character analysis are sufficient for Crunchyroll TTS.
      // Missing VAD/embedding models may reduce speaker confidence, but must
      // never disable subtitle playback.
      if (this.effectiveSubtitleSource === 'crunchyroll') return undefined;

      const audioSource = effectiveAudioSource(this.activeProfile, this.audioSources);
      if (!audioSource) {
        return 'Keine Audioquelle verfuegbar.';
      }
      if (!audioSource.available) {
        return audioSource.reason ?? 'Audioquelle ist nicht verfuegbar.';
      }

      const requiredAudioModels = ['vad-silero-onnx', 'speaker-3dspeaker-campplus-en', 'voice-classifier-syntropic-200k'];
      const missing = requiredAudioModels
        .filter((id) => !this.modelStatus.some((model) => model.id === id && model.installed));

      if (missing.length > 0) {
        return `Audioanalyse-Modelle fehlen: ${missing.join(', ')}`;
      }

      return undefined;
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

      const shouldSpeak = duplicateDetector?.shouldSpeak(decision.result) ?? false;
      this.debug.duplicateDetected = !shouldSpeak;
      if (!shouldSpeak) {
        return;
      }

      const detectedAt = Date.now();
      duplicateDetector?.markSpoken(decision.result, detectedAt);
      const speakerMatch = await this.waitForSpeakerMatch(decision.result.capturedAt);
      const speaker = this.activeProfile.speakers.find((candidate) => candidate.id === speakerMatch.speakerId);
      const voiceId = speaker?.assignedTtsVoiceId ?? this.activeProfile.ttsSettings.defaultVoiceId;
      const ttsText = normalizeTtsText(decision.result.normalizedText);
      const speed = this.computeSpeechSpeed(ttsText);
      const ttsStartedAt = Date.now();
      const supertonicVoiceId = selectSupertonicVoice(undefined, speakerMatch.speakerId, speaker?.voiceClass);

      void sidecarClient?.synthesizeRealtimeSupertonic({
        text: ttsText,
        voiceId,
        speed,
        queueMode: 'finish',
        speakerId: speakerMatch.speakerId ?? null,
        character: null,
        supertonicVoiceId
      });
      this.setLiveTts(null, ttsText, speakerMatch.speakerId ?? null, undefined, 'Supertonic 3', supertonicVoiceId, 'generating');
      this.liveTts.speakerName = speaker?.name ?? speakerMatch.speakerId ?? 'unbekannt';
      this.liveTts.attributes = speaker
        ? `${speaker.voiceClass === 'male' ? 'männlich' : speaker.voiceClass === 'female' ? 'weiblich' : 'Geschlecht unbekannt'} · Alter unbekannt`
        : 'unbekannt';
      this.debug.ttsText = ttsText;
      this.debug.ttsVoiceId = supertonicVoiceId;

      const detectedSubtitle: DetectedSubtitle = {
        ...decision.result,
        acceptedAt: detectedAt,
        speakerId: speakerMatch.speakerId,
        ttsVoiceId: supertonicVoiceId,
        totalLatencyMs: ttsStartedAt - decision.result.capturedAt
      };
      this.debug.totalLatencyMs = detectedSubtitle.totalLatencyMs ?? 0;
      this.detectedSubtitles.unshift(detectedSubtitle);
      this.detectedSubtitles = this.detectedSubtitles.slice(0, 20);
      this.runtimeStatus.currentSpeakerId = speakerMatch.speakerId;
      this.runtimeStatus.currentVoiceId = supertonicVoiceId;
    },

    async waitForSpeakerMatch(
      subtitleCapturedAtMs: number,
      options: { allowSidecarWindow?: boolean; preferSidecarWindow?: boolean } = {}
    ): Promise<ReturnType<SpeakerMatcher['match']>> {
      const settings = this.activeProfile.speakerSettings;
      const matcher = new SpeakerMatcher(settings);
      const deadline = Date.now() + settings.maxSpeakerWaitMs;
      let requestedSidecarWindow = false;
      const requestSidecarWindow = async () => {
        requestedSidecarWindow = true;
        const desiredCaptureTimeMs = subtitleCapturedAtMs + Math.min(settings.cueSpeakerWindowAfterMs, settings.maxSpeakerWaitMs);
        const remainingWaitMs = Math.min(
          Math.max(0, desiredCaptureTimeMs - Date.now()),
          Math.max(0, deadline - Date.now())
        );
        if (remainingWaitMs > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, remainingWaitMs));
        }
        const inferenceTimeoutMs = Math.max(1, deadline - Date.now());
        await sidecarClient?.identifySpeakerWindow(
          {
            targetMs: Math.round(subtitleCapturedAtMs),
            windowBeforeMs: settings.cueSpeakerWindowBeforeMs,
            windowAfterMs: settings.cueSpeakerWindowAfterMs,
            minimumSamplesMs: settings.cueSpeakerWindowMinimumMs
          },
          inferenceTimeoutMs
        );
      };

      if (options.preferSidecarWindow) {
        await requestSidecarWindow();
      }

      let match = matcher.match(subtitleCapturedAtMs, this.timedSpeakerSegments);

      while (!match.speakerId && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now())));
        });
        match = matcher.match(subtitleCapturedAtMs, this.timedSpeakerSegments);
      }

      if (!match.speakerId && options.allowSidecarWindow && !requestedSidecarWindow) {
        await requestSidecarWindow();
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
      return speechSpeedForProfile(text, this.activeProfile);
    },

    updateCaptureMetrics(metrics: CaptureMetrics): void {
      this.debug.captureFps = metrics.captureFps;
      this.debug.captureActive = this.running && !this.paused && this.effectiveSubtitleSource === 'ocr';
      this.debug.ocrActive =
        this.running && !this.paused && this.effectiveSubtitleSource === 'ocr' && this.activeProfile.ocrSettings.enabled;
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

    async loadActiveProfileCharacters(): Promise<void> {
      const seriesId = this.activeProfile.seriesId;
      if (!seriesId) {
        this.episodeCharacters = [];
        return;
      }
      const registry = await window.anivox.invoke('episode:get-characters', seriesId);
      this.setSeriesCharacters(seriesId, registry?.characters ?? []);
    },

    async refreshOpenAiTokenUsage(): Promise<void> {
      const tokenUsage = await window.anivox.invoke('episode:get-token-usage', plainIpcData({
        dailyLimit: this.settings.episodePreparation.dailyTokenLimit,
        safetyReserve: this.settings.episodePreparation.openAiSafetyReserve
      }));
      // Das Tokenkonto ist global und darf beim Wechseln oder Leeren eines
      // Episoden-Runtimes nicht zusammen mit dessen Status verschwinden.
      this.openAiTokenUsage = tokenUsage;
      this.setActiveSeriesPreparation({
        ...this.episodePreparation,
        model: this.settings.episodePreparation.openAiModel,
        tokenUsage
      });
    },

    async applyProfileSettings(settings: AppSettings): Promise<void> {
      const previousProfileId = this.settings.activeProfileId;
      if (previousProfileId !== settings.activeProfileId) sidecarClient?.stopTts();
      this.settings = settings;
      this.restoreActiveSeriesRuntime();
      await this.loadActiveProfileCharacters();
      this.restoreActiveSeriesRuntime();
      await this.refreshOpenAiTokenUsage();
      if (previousProfileId === settings.activeProfileId) return;
      await window.anivox.invoke('overlay:update-region', plainIpcData(this.activeProfile.captureRegion));
      this.resetRuntimeServices();
      void this.runEpisodeQueue();
    },

    async selectProfile(profileId: string): Promise<void> {
      const profile = this.settings.profiles.find((candidate) => candidate.id === profileId);
      if (!profile) {
        return;
      }

      const detectedSeriesName = this.browserBridge.connected && this.browserBridge.cues.length > 0
        ? this.browserBridge.playbackInfo?.seriesName?.trim()
        : undefined;
      if (detectedSeriesName && profile.seriesId !== animeSeriesId(detectedSeriesName)) {
        const settings = await window.anivox.invoke('anime-profile:ensure', detectedSeriesName, animeSeriesId(detectedSeriesName));
        await this.applyProfileSettings(settings);
        this.setSeriesPreparation(animeSeriesId(detectedSeriesName), {
          ...this.episodePreparation,
          message: `Die geöffnete Folge gehört zu „${detectedSeriesName}“; dieses Profil bleibt deshalb aktiv.`
        });
        return;
      }

      const settings = await window.anivox.invoke('anime-profile:select', profileId);
      await this.applyProfileSettings(settings);
    },

    async createProfile(name: string): Promise<void> {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }
      const settings = this.browserBridge.connected && this.browserBridge.cues.length > 0
        ? await window.anivox.invoke('anime-profile:reconcile', [{ seriesId: animeSeriesId(trimmed), seriesName: trimmed }])
        : await window.anivox.invoke('anime-profile:ensure', trimmed, animeSeriesId(trimmed));
      await this.applyProfileSettings(settings);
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

    async updateSeriesName(seriesName: string): Promise<void> {
      const trimmed = seriesName.trim();
      if (!trimmed) return;
      const settings = await window.anivox.invoke('anime-profile:ensure', trimmed, animeSeriesId(trimmed));
      await this.applyProfileSettings(settings);
    },

    async updateEpisodePreparationSettings(patch: Partial<AppSettings['episodePreparation']>): Promise<void> {
      const previousEnabled = this.settings.episodePreparation.enabled;
      const previousQwen = { ...this.settings.episodePreparation.qwen };
      const qwen = patch.qwen
        ? { ...this.settings.episodePreparation.qwen, ...patch.qwen }
        : { ...this.settings.episodePreparation.qwen };
      if (patch.enabled === true) qwen.enabled = true;
      this.settings = {
        ...this.settings,
        episodePreparation: {
          ...this.settings.episodePreparation,
          ...patch,
          qwen
        }
      };
      await this.saveSettings();
      await this.refreshOpenAiTokenUsage();
      const qwenModeChanged = previousQwen.enabled !== qwen.enabled;
      const qwenRenderConfigurationChanged = (
        previousQwen.voiceDesignModel !== qwen.voiceDesignModel ||
        previousQwen.voiceCloneModel !== qwen.voiceCloneModel ||
        previousQwen.modelRevision !== qwen.modelRevision ||
        previousQwen.device !== qwen.device ||
        previousQwen.dtype !== qwen.dtype ||
        previousQwen.cpuOffload !== qwen.cpuOffload
      );
      if (qwenModeChanged || qwenRenderConfigurationChanged) {
        this.qwenAutomaticBatchSize = null;
        this.qwenBatchDevice = null;
        qwenWorkerGeneration += 1;
        for (const item of this.episodeQueueItems) {
          await window.anivox.invoke('episode-queue:reset-pipelines', item.id, ['qwen']);
          if (qwenRenderConfigurationChanged && item.analysisHash) {
            await window.anivox.invoke(
              'episode:clear-audio-engine', item.seriesId, item.episodeId, item.analysisHash, 'qwen'
            );
          }
          preparedEpisodeByKey.delete(episodeRuntimeKey(item.seriesId, item.episodeId));
        }
        this.clearActivePreparedRuntime();
        await this.refreshEpisodeQueue();
        const activeSeriesId = this.activeProfile.seriesId;
        const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
        const activeItem = this.episodeQueueItems.find((item) =>
          item.seriesId === activeSeriesId && item.episodeId === activeEpisodeId && item.analysis && item.analysisHash
        );
        if (activeItem) {
          const activeEntry = await window.anivox.invoke('episode-queue:get', activeItem.id);
          if (activeEntry) await this.activateQueuedEpisode(activeEntry.item, activeEntry.payload);
        }
      }
      if (patch.enabled === false) {
        if (this.activeQueueItemId) {
          await this.updateQueuedEpisode(this.activeQueueItemId, { status: 'waiting' });
        }
        episodePreparationGeneration += 1;
        qwenWorkerGeneration += 1;
        supertonicWorkerGeneration += 1;
        if (episodeQueueWorkerSeriesId && episodeQueueWorkerEpisodeId) {
          await window.anivox.invoke(
            'episode:cancel-analysis', episodeQueueWorkerSeriesId, episodeQueueWorkerEpisodeId
          );
        }
        pendingQuotaEpisode = undefined;
        pendingQuotaQueueItemId = undefined;
        preparedAudioByCue = new Map();
        preparedSupertonicAudioByCue = new Map();
        episodeSpeechGroupOwnerByCue = new Map();
        for (const item of this.episodeQueueItems) {
          const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
          if (current.state === 'idle' || current.state === 'ready') continue;
          this.setSeriesPreparation(item.seriesId, {
            ...current,
            state: 'idle',
            qwenPreload: current.qwenPreload.state === 'disabled'
              ? current.qwenPreload
              : { ...current.qwenPreload, state: 'cancelled', error: null },
            supertonicPreload: current.supertonicPreload.state === 'disabled'
              ? current.supertonicPreload
              : { ...current.supertonicPreload, state: 'cancelled', error: null },
            quotaConfirmationRequired: false,
            message: 'AI ist deaktiviert; AniVox verwendet den bisherigen lokalen Ablauf.'
          }, item.id, item.episodeId);
        }
      } else if (patch.enabled === true || (!previousEnabled && this.settings.episodePreparation.enabled) || qwenModeChanged || qwenRenderConfigurationChanged) {
        await this.resumeAvailableTtsPipelines();
        void this.runEpisodeQueue();
      }
    },

    async resumeAvailableTtsPipelines(): Promise<void> {
      const resetIds = new Set<string>();
      for (const item of this.episodeQueueItems) {
        const pipelines: EpisodePipeline[] = [];
        if (
          this.settings.episodePreparation.qwen.enabled &&
          this.qwenAvailable &&
          item.pipelines.qwen.state === 'disabled'
        ) pipelines.push('qwen');
        if (this.supertonicAvailable && item.pipelines.supertonic.state === 'disabled') {
          pipelines.push('supertonic');
        }
        if (pipelines.length === 0) continue;
        await window.anivox.invoke('episode-queue:reset-pipelines', item.id, pipelines);
        resetIds.add(item.id);
      }
      if (resetIds.size > 0) await this.refreshEpisodeQueue();
      if (this.settings.episodePreparation.enabled) void this.runEpisodeQueue();
    },

    async confirmLowQuotaAnalysis(): Promise<void> {
      const activeSeriesId = this.activeProfile.seriesId;
      const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
      const item = activeSeriesId
        ? this.episodeQueueItems.find((candidate) =>
          candidate.seriesId === activeSeriesId &&
          candidate.episodeId === activeEpisodeId &&
          candidate.preparationStatus?.quotaConfirmationRequired
        ) ?? this.episodeQueueItems.find((candidate) =>
          candidate.seriesId === activeSeriesId && candidate.preparationStatus?.quotaConfirmationRequired
        )
        : undefined;
      if (item) {
        const entry = await window.anivox.invoke('episode-queue:get', item.id);
        if (!entry) {
          this.lastError = 'Die gespeicherte Folge für die bestätigte KI-Analyse wurde nicht gefunden.';
          return;
        }
        allowLowQuotaQueueItemIds.add(item.id);
        await window.anivox.invoke('episode-queue:reset-pipelines', item.id, ['analysis'], true);
        await this.updateQueuedEpisode(item.id, { status: 'waiting', error: null });
        if (pendingQuotaQueueItemId === item.id) {
          pendingQuotaEpisode = undefined;
          pendingQuotaQueueItemId = undefined;
        }
        const current = this.runtimeForSeries(item.seriesId, item.episodeId).preparation;
        this.setSeriesPreparation(item.seriesId, { ...current, quotaConfirmationRequired: false }, item.id, item.episodeId);
        void this.runEpisodeQueue();
        return;
      }
      if (!pendingQuotaEpisode) return;
      episodePreparationGeneration += 1;
      void this.prepareEpisode(pendingQuotaEpisode, episodePreparationGeneration, true);
    },

    cancelLowQuotaAnalysis(): void {
      const activeSeriesId = this.activeProfile.seriesId;
      const activeEpisodeId = activeSeriesId ? this.activeEpisodeBySeries[activeSeriesId] : undefined;
      const item = activeSeriesId
        ? this.episodeQueueItems.find((candidate) =>
          candidate.seriesId === activeSeriesId &&
          candidate.episodeId === activeEpisodeId &&
          candidate.preparationStatus?.quotaConfirmationRequired
        ) ?? this.episodeQueueItems.find((candidate) =>
          candidate.seriesId === activeSeriesId && candidate.preparationStatus?.quotaConfirmationRequired
        )
        : pendingQuotaQueueItemId
          ? this.episodeQueueItems.find((candidate) => candidate.id === pendingQuotaQueueItemId)
          : undefined;
      if (!item || pendingQuotaQueueItemId === item.id) {
        pendingQuotaEpisode = undefined;
        pendingQuotaQueueItemId = undefined;
      }
      const current = item
        ? this.runtimeForSeries(item.seriesId, item.episodeId).preparation
        : this.episodePreparation;
      const cancelled: EpisodePreparationStatus = {
        ...current,
        state: 'idle',
        qwenPreload: current.qwenPreload.state === 'disabled'
          ? current.qwenPreload
          : { ...current.qwenPreload, state: 'cancelled', error: null },
        supertonicPreload: current.supertonicPreload.state === 'disabled'
          ? current.supertonicPreload
          : { ...current.supertonicPreload, state: 'cancelled', error: null },
        quotaConfirmationRequired: false,
        message: 'OpenAI-Analyse wurde abgebrochen; es wurde kein Request gesendet.'
      };
      if (item) this.setSeriesPreparation(item.seriesId, cancelled, item.id, item.episodeId);
      else this.setActiveSeriesPreparation(cancelled);
    },

    async updateEpisodeCharacter(characterId: string, patch: { canonicalName?: string | null; voiceDescription?: string }): Promise<void> {
      const episode = currentPreparedEpisode;
      const character = this.episodeCharacters.find((entry) => entry.characterId === characterId);
      if (!episode || !character) return;
      episodeQueueWorkerPauseRequested = true;
      try {
        if (episodeQueueWorkerSeriesId === episode.seriesId) {
          episodePreparationGeneration += 1;
          while (episodeQueueWorkerRunning) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
          }
        }
        const qwenOwnsSeries = this.episodeQueueItems.find((item) => item.id === qwenWorkerItemId)?.seriesId === episode.seriesId;
        const supertonicOwnsSeries = this.episodeQueueItems.find((item) => item.id === supertonicWorkerItemId)?.seriesId === episode.seriesId;
        if (qwenOwnsSeries) qwenWorkerGeneration += 1;
        if (supertonicOwnsSeries) supertonicWorkerGeneration += 1;
        while ((qwenOwnsSeries && qwenWorkerRunning) || (supertonicOwnsSeries && supertonicWorkerRunning)) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
        }
        const updated: CharacterAnalysis = {
          ...character,
          canonicalName: patch.canonicalName === undefined ? character.canonicalName : patch.canonicalName,
          voiceProfile: {
            ...character.voiceProfile,
            voiceDescription: patch.voiceDescription ?? character.voiceProfile.voiceDescription
          }
        };
        const registry = await window.anivox.invoke('episode:update-character', episode.seriesId, plainIpcData(updated));
        this.setSeriesCharacters(episode.seriesId, registry.characters);
        for (const item of this.episodeQueueItems.filter((candidate) => candidate.seriesId === episode.seriesId)) {
          await window.anivox.invoke('episode-queue:reset-pipelines', item.id, ['qwen', 'supertonic']);
          const updatedAnalysis = item.analysis ? {
            ...item.analysis,
            characters: item.analysis.characters.map((entry) =>
              registry.characters.find((candidate) => candidate.characterId === entry.characterId) ?? entry
            )
          } : null;
          const preparationStatus = {
            ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Charakter geändert; erneute Verarbeitung wartet.'),
            animeTitle: item.animeName,
            episodeLabel: item.episodeNumber ?? item.episodeTitle ?? item.episodeId
          };
          this.setSeriesPreparation(item.seriesId, preparationStatus, item.id, item.episodeId);
          await this.updateQueuedEpisode(item.id, {
            status: 'waiting',
            ...(updatedAnalysis ? { analysis: updatedAnalysis } : {}),
            processedSubtitles: 0,
            progress: 0,
            error: null,
            preparationStatus
          });
        }
      } finally {
        episodeQueueWorkerPauseRequested = false;
        void this.runEpisodeQueue();
      }
    },

    async updateCurrentCueSpeaker(speakerId: string | null): Promise<void> {
      const episode = currentPreparedEpisode;
      const cueIndex = this.browserBridge.currentCueIndex;
      const lineId = episodeLineByCue.get(cueIndex);
      if (!episode || !lineId) return;
      episodeQueueWorkerPauseRequested = true;
      try {
        if (episodeQueueWorkerSeriesId === episode.seriesId) {
          episodePreparationGeneration += 1;
          while (episodeQueueWorkerRunning) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
          }
        }
        const qwenOwnsEpisode = qwenWorkerItemId === this.episodeQueueItems.find((item) =>
          item.seriesId === episode.seriesId && item.episodeId === episode.episodeId
        )?.id;
        const supertonicOwnsEpisode = supertonicWorkerItemId === this.episodeQueueItems.find((item) =>
          item.seriesId === episode.seriesId && item.episodeId === episode.episodeId
        )?.id;
        if (qwenOwnsEpisode) qwenWorkerGeneration += 1;
        if (supertonicOwnsEpisode) supertonicWorkerGeneration += 1;
        while ((qwenOwnsEpisode && qwenWorkerRunning) || (supertonicOwnsEpisode && supertonicWorkerRunning)) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
        }
        const updated = await window.anivox.invoke(
          'episode:update-line-speaker', episode.seriesId, episode.episodeId, episode.analysisHash, lineId, speakerId
        );
        if (!updated) {
          this.lastError = 'Die manuelle Sprecherzuordnung konnte nicht gespeichert werden.';
          return;
        }
        episodeSpeakerByCue.set(cueIndex, speakerId);
        const renderJobCueIndex = episodeSpeechGroupOwnerByCue.get(cueIndex) ?? cueIndex;
        preparedAudioByCue.delete(renderJobCueIndex);
        preparedSupertonicAudioByCue.delete(renderJobCueIndex);
        const queueItem = this.episodeQueueItems.find((item) =>
          item.seriesId === episode.seriesId && item.episodeId === episode.episodeId
        );
        if (queueItem) {
          await window.anivox.invoke('episode-queue:reset-pipelines', queueItem.id, ['qwen', 'supertonic']);
          const debug = this.runtimeForSeries(queueItem.seriesId, queueItem.episodeId).analysisDebug;
          if (debug) this.setSeriesAnalysisDebug(queueItem.seriesId, { ...debug, analysis: plainIpcData(updated) }, queueItem.episodeId);
          const preparationStatus = {
            ...createIdleEpisodePreparation(this.settings.episodePreparation.openAiModel, 'Sprecher geändert; erneute Verarbeitung wartet.'),
            animeTitle: queueItem.animeName,
            episodeLabel: queueItem.episodeNumber ?? queueItem.episodeTitle ?? queueItem.episodeId
          };
          this.setSeriesPreparation(queueItem.seriesId, preparationStatus, queueItem.id, queueItem.episodeId);
          await this.updateQueuedEpisode(queueItem.id, {
            status: 'waiting',
            analysis: plainIpcData(updated),
            processedSubtitles: 0,
            progress: 0,
            error: null,
            preparationStatus
          });
        }
      } finally {
        episodeQueueWorkerPauseRequested = false;
        void this.runEpisodeQueue();
      }
    },

    async deleteProfile(profileId: string): Promise<void> {
      const profile = this.settings.profiles.find((candidate) => candidate.id === profileId);
      const ownsSeriesData = Boolean(profile?.seriesId) && this.settings.profiles.filter(
        (candidate) => candidate.seriesId === profile?.seriesId
      ).length <= 1;
      const deletedQueueIds = new Set(
        profile?.seriesId
          ? this.episodeQueueItems.filter((item) => item.seriesId === profile.seriesId).map((item) => item.id)
          : []
      );
      if (profile?.seriesId) profilesBeingDeleted.add(profile.seriesId);
      episodeQueueWorkerPauseRequested = true;
      if (profile?.seriesId && episodeQueueWorkerSeriesId === profile.seriesId) {
        episodePreparationGeneration += 1;
        while (episodeQueueWorkerRunning) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
        }
      }
      const qwenWorkerSeriesId = this.episodeQueueItems.find((item) => item.id === qwenWorkerItemId)?.seriesId;
      const supertonicWorkerSeriesId = this.episodeQueueItems.find((item) => item.id === supertonicWorkerItemId)?.seriesId;
      if (profile?.seriesId && qwenWorkerSeriesId === profile.seriesId) qwenWorkerGeneration += 1;
      if (profile?.seriesId && supertonicWorkerSeriesId === profile.seriesId) supertonicWorkerGeneration += 1;
      while (
        (qwenWorkerRunning && qwenWorkerSeriesId === profile?.seriesId) ||
        (supertonicWorkerRunning && supertonicWorkerSeriesId === profile?.seriesId)
      ) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
      }
      if (profile?.seriesId) {
        while ((manualVoiceTestsBySeries.get(profile.seriesId) ?? 0) > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
        }
      }
      try {
        const settings = await window.anivox.invoke('anime-profile:delete', profileId);
        await this.refreshEpisodeQueue();
        if (profile?.seriesId && ownsSeriesData) {
          for (const key of Object.keys(this.animeEpisodeRuntime)) {
            if (key.startsWith(`${profile.seriesId}\n`)) delete this.animeEpisodeRuntime[key];
          }
          delete this.activeEpisodeBySeries[profile.seriesId];
          delete this.animeCharactersBySeries[profile.seriesId];
          delete this.testingCharacterVoiceBySeries[profile.seriesId];
          for (const key of preparedEpisodeByKey.keys()) {
            if (key.startsWith(`${profile.seriesId}\n`)) preparedEpisodeByKey.delete(key);
          }
          for (const queueId of deletedQueueIds) allowLowQuotaQueueItemIds.delete(queueId);
          if (currentPreparedEpisode?.seriesId === profile.seriesId) this.clearActivePreparedRuntime();
        }
        await this.applyProfileSettings(settings);
      } finally {
        if (profile?.seriesId) profilesBeingDeleted.delete(profile.seriesId);
        episodeQueueWorkerPauseRequested = false;
        void this.runEpisodeQueue();
      }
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

    async testEpisodeCharacterVoice(characterId: string): Promise<void> {
      const character = this.episodeCharacters.find((entry) => entry.characterId === characterId);
      const seriesId = this.activeProfile.seriesId;
      const profile = this.activeProfile;
      if (!character || !sidecarClient?.connected) {
        this.lastError = 'Die Charakterstimme kann erst mit verbundenem Sidecar getestet werden.';
        return;
      }

      if (seriesId) this.testingCharacterVoiceBySeries[seriesId] = characterId;
      this.testingCharacterVoiceId = characterId;
      manualVoiceTestsInFlight += 1;
      if (seriesId) manualVoiceTestsBySeries.set(seriesId, (manualVoiceTestsBySeries.get(seriesId) ?? 0) + 1);
      try {
        let preparationError: string | undefined;
        if (this.settings.episodePreparation.qwen.enabled) {
          const voiceResult = await sidecarClient.prepareQwenVoice({
            seriesId: seriesId ?? animeSeriesId(profile.seriesName ?? profile.name),
            character: plainIpcData(character),
            qwen: plainIpcData(this.settings.episodePreparation.qwen),
            referenceSpeed: profile.ttsSettings.speed
          });
          preparationError = voiceResult?.error;
          await sidecarClient.releaseQwenVoiceDesign();
        }
        const prepared = await sidecarClient.prerender({
          seriesId: seriesId ?? animeSeriesId(profile.seriesName ?? profile.name),
          text: 'Guten Tag. Dies ist meine dauerhafte Charakterstimme.',
          language: 'German',
          speakerId: character.characterId,
          character: plainIpcData(character),
          performance: { emotion: 'neutral', intensity: 0, pace: 'normal', volume: 'normal' },
          qwen: plainIpcData(this.settings.episodePreparation.qwen),
          fallbackVoiceId: deterministicFallbackVoice(character, profile),
          supertonicVoiceId: selectSupertonicVoice(character, character.characterId),
          speed: 1,
          referenceSpeed: profile.ttsSettings.speed,
          availableDurationMs: 10_000
        });
        if (!prepared) throw new Error('Der Sidecar hat keine Teststimme zurückgegeben.');
        const wavBase64 = await window.anivox.invoke('episode:read-audio', prepared.cacheKey);
        if (!wavBase64) throw new Error('Die erzeugte Test-WAV konnte nicht aus dem Cache geladen werden.');
        if (this.activeProfile.seriesId === seriesId) {
          this.runtimeStatus.currentSpeakerId = character.characterId;
          this.runtimeStatus.currentVoiceId = prepared.voiceId;
          this.debug.ttsText = 'Guten Tag. Dies ist meine dauerhafte Charakterstimme.';
          this.debug.ttsVoiceId = prepared.voiceId;
        }
        await sidecarClient.playPreparedAudio(wavBase64, prepared, `character-test-${characterId}-${Date.now()}`);
        const fallbackReason = prepared.fallbackReason ?? preparationError;
        const current = seriesId ? this.runtimeForSeries(seriesId).preparation : this.episodePreparation;
        const status = {
          ...current,
          message: fallbackReason
            ? `${character.canonicalName ?? characterId}: ${prepared.engine}-Fallback (${fallbackReason})`
            : `${character.canonicalName ?? characterId}: Charakterstimme erfolgreich getestet (${prepared.engine}).`
        };
        if (seriesId) this.setSeriesPreparation(seriesId, status);
        else this.episodePreparation = status;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (seriesId) {
          const current = this.runtimeForSeries(seriesId).preparation;
          this.setSeriesPreparation(seriesId, { ...current, message });
        } else {
          this.lastError = message;
        }
      } finally {
        manualVoiceTestsInFlight = Math.max(0, manualVoiceTestsInFlight - 1);
        if (seriesId) {
          const remaining = Math.max(0, (manualVoiceTestsBySeries.get(seriesId) ?? 1) - 1);
          if (remaining === 0) manualVoiceTestsBySeries.delete(seriesId);
          else manualVoiceTestsBySeries.set(seriesId, remaining);
        }
        if (seriesId && this.testingCharacterVoiceBySeries[seriesId] === characterId) {
          this.testingCharacterVoiceBySeries[seriesId] = null;
        }
        if (this.activeProfile.seriesId === seriesId && this.testingCharacterVoiceId === characterId) {
          this.testingCharacterVoiceId = null;
        }
      }
    },

    async testVoice(voice: TtsVoice): Promise<void> {
      manualVoiceTestsInFlight += 1;
      try {
        await sidecarClient?.synthesize({
          text: 'Dies ist eine deutsche Teststimme.',
          voiceId: voice.id,
          speed: this.activeProfile.ttsSettings.speed,
          queueMode: 'interrupt'
        });
      } finally {
        manualVoiceTestsInFlight = Math.max(0, manualVoiceTestsInFlight - 1);
      }
    },

    async stopTts(): Promise<void> {
      sidecarClient?.stopTts();
      if (this.liveTts.status === 'playing' || this.liveTts.status === 'generating') {
        this.liveTts.status = 'idle';
      }
    },

    downloadModel(modelId: string): void {
      sidecarClient?.downloadModel(modelId);
    },

    async installQwen(): Promise<string> {
      const result = await window.anivox.invoke('qwen:install', {
        device: this.settings.episodePreparation.qwen.device
      });
      if (result.restarted) {
        this.runtimeStatus = await window.anivox.invoke('sidecar:ensure');
        if (this.runtimeStatus.sidecarPort) {
          await this.connectSidecar(this.runtimeStatus.sidecarPort);
        }
      }
      this.qwenAvailable = result.installed && result.restarted;
      if (this.qwenAvailable) await this.resumeAvailableTtsPipelines();
      if (!result.installed) this.lastError = result.message;
      return result.message;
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

    async startAudioCapture(sidecarPort: number): Promise<boolean> {
      const audioSource = effectiveAudioSource(this.activeProfile, this.audioSources);
      if (!audioSource) {
        this.lastError = 'Keine Audioquelle verfuegbar.';
        this.debug.audioCaptureActive = false;
        return false;
      }

      this.debug.audioSourceName = audioSource.name;
      const captureStatus = await window.anivox.invoke('audio-capture:start', {
        source: plainIpcData(audioSource),
        sidecarPort
      });
      if (captureStatus.running) {
        this.debug.audioCaptureActive = true;
        this.debug.audioSourceName = captureStatus.sourceName ?? audioSource.name;
        return true;
      }

      const fallback =
        audioSource.type === 'system-loopback'
          ? browserProcessFallbackSource(this.audioSources)
          : systemLoopbackSource(this.audioSources);
      if (!fallback || !fallback.available || fallback.id === audioSource.id) {
        this.lastError = captureStatus.error ?? 'Audio-Capture konnte nicht gestartet werden.';
        this.debug.audioCaptureActive = false;
        return false;
      }

      const fallbackStatus = await window.anivox.invoke('audio-capture:start', {
        source: plainIpcData(fallback),
        sidecarPort
      });
      this.debug.audioCaptureActive = fallbackStatus.running;
      this.debug.audioSourceName = fallbackStatus.sourceName ?? fallback.name;
      if (fallbackStatus.running) {
        this.lastError = undefined;
        return true;
      }
      this.lastError = fallbackStatus.error ?? captureStatus.error ?? 'Audio-Capture konnte nicht gestartet werden.';
      return false;
    },

    async saveSettings(): Promise<void> {
      this.settings = await window.anivox.invoke('settings:save', plainIpcData(this.settings));
    }
  }
});
