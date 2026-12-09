import type { SubtitleCue, SubtitleStyleFilterSettings } from './subtitle';
import { createSubtitleCueDebugRow } from '../subtitles/styleFilter';

export const EPISODE_ANALYSIS_SCHEMA_VERSION = 5;
export const EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION = 3;
export const CHARACTER_IDENTIFICATION_SCHEMA_VERSION = 2;
export const DIALOGUE_ANALYSIS_SCHEMA_VERSION = 2;
export const CHARACTER_REGISTRY_SCHEMA_VERSION = 4;
export const CHARACTER_IDENTIFICATION_PROMPT_VERSION = '2026-09-09.1-compact-shared-voice';
export const DIALOGUE_ANALYSIS_PROMPT_VERSION = '2026-09-09.2-contextual-groups';
export const DIALOGUE_TRANSLATION_PROMPT_VERSION = '2026-09-10.1-contextual-german-translation';
export const MULTILINGUAL_NAME_EVIDENCE_PROMPT_VERSION = '2026-09-10.1-ass-speaker-names';
export const BILINGUAL_CONTEXT_PROMPT_VERSION = '2026-09-10.1-german-english-context';

export type AnalysisLineType = 'dialogue' | 'narration' | 'song' | 'sign' | 'unknown';
export type CharacterGender = 'male' | 'female' | 'androgynous' | 'unknown';
export type ApparentAge = 'child' | 'teen' | 'young_adult' | 'adult' | 'older' | 'unknown';
export type VoicePitch = 'very_low' | 'low' | 'medium' | 'high' | 'very_high' | 'unknown';
export type OpenAiReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type LineEmotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'fearful'
  | 'surprised'
  | 'disgusted'
  | 'bored'
  | 'sarcastic'
  | 'embarrassed'
  | 'excited'
  | 'determined'
  | 'other';

export interface CharacterVoiceProfile {
  gender: CharacterGender;
  apparentAge: ApparentAge;
  pitch: VoicePitch;
  /** Engine-neutral permanent voice identity used by Qwen and preset selection. */
  voiceDescription: string;
}

export interface CharacterAnalysis {
  characterId: string;
  canonicalName: string | null;
  aliases: string[];
  voiceProfile: CharacterVoiceProfile;
  identity?: CharacterIdentity;
}

export interface CharacterAliasEvidence {
  name: string;
  kind: 'name' | 'role' | 'localized';
  source: 'analysis' | 'subtitle' | 'legacy' | 'manual';
  status: 'proposed' | 'confirmed' | 'rejected';
  episodeId?: string;
  language?: string;
  lineIds?: string[];
}

export interface CharacterIdentity {
  kind: 'named' | 'provisional';
  episodeId?: string;
  speaking: 'unverified' | 'speaking' | 'non-speaking';
  aliases: CharacterAliasEvidence[];
  voiceLocked?: boolean;
}

export interface CharacterIdentityChange {
  kind: 'merge' | 'split';
  fromId: string;
  toId: string;
  at: string;
  episodeId?: string;
  lineId?: string;
  /** Preserve the discarded identity and voice so the decision is traceable. */
  source: CharacterAnalysis;
}

export type CharacterIdentityEdit =
  | { kind: 'merge'; fromId: string; toId: string }
  | { kind: 'split'; fromId: string; name: string; episodeId: string; analysisHash: string; lineId: string }
  | { kind: 'confirm-alias'; characterId: string; name: string }
  | { kind: 'reject-alias'; characterId: string; name: string }
  | { kind: 'set-speaking'; characterId: string; speaking: 'speaking' | 'non-speaking' };

export interface LinePerformance {
  emotion: LineEmotion;
  intensity: number;
  pace: 'slow' | 'normal' | 'fast';
  volume: 'whisper' | 'soft' | 'normal' | 'loud' | 'shout';
}

export interface LineAnalysis {
  lineId: string;
  speakerId: string | null;
  speechGroupId: string | null;
  type: AnalysisLineType;
  performance: LinePerformance;
  /** Present only when a non-German subtitle track had to be translated. */
  germanText?: string | undefined;
}

export interface EpisodeIdentification {
  schemaVersion: number;
  seriesId: string;
  episodeId: string;
  animeTitle: string | null;
  episodeNumber: string | null;
  episodeTitle: string | null;
  characters: CharacterAnalysis[];
}

export interface EpisodeDialogueAnalysis {
  schemaVersion: number;
  seriesId: string;
  episodeId: string;
  lines: LineAnalysis[];
}

export interface EpisodeSpeakerAnalysis {
  schemaVersion: number;
  seriesId: string;
  episodeId: string;
  episodeInfo: EpisodeInfoAnalysis;
  characters: CharacterAnalysis[];
  lines: LineAnalysis[];
  identityInputHash?: string;
  identityAudioRevision?: string;
}

export interface EpisodeInfoAnalysis {
  animeTitle: string | null;
  episodeNumber: string | null;
  episodeTitle: string | null;
}

export interface EpisodeDialogueLine {
  id: string;
  cueIndex: number;
  startMs: number;
  endMs: number;
  style: string;
  name: string | null;
  originalText: string;
  text: string;
  localTypeHint: AnalysisLineType;
}

export interface EpisodeSpeakerNameHint {
  startMs: number;
  endMs: number;
  /** Primary German line IDs overlapping this named cue. */
  lineIds: string[];
  names: Array<{
    language: string;
    name: string;
  }>;
}

export interface EpisodeAuxiliarySubtitleLine {
  id: string;
  startMs: number;
  endMs: number;
  style: string;
  text: string;
}

export interface EpisodeSubtitleEvidence {
  mode: 'speaker-names' | 'bilingual-context';
  availableLanguages: string[];
  speakerNameHints: EpisodeSpeakerNameHint[];
  /** Included only when no ASS track contains names and English is available beside German. */
  englishTrack?: {
    language: string;
    lines: EpisodeAuxiliarySubtitleLine[];
  } | undefined;
}

export function resolveEpisodeLineSpeechText(
  line: Pick<EpisodeDialogueLine, 'text'>,
  analysis: Pick<LineAnalysis, 'germanText'>
): string {
  return analysis.germanText?.trim() || line.text;
}

export interface CharacterRegistry {
  schemaVersion: number;
  seriesId: string;
  seriesName: string;
  characters: CharacterAnalysis[];
  updatedAt: string;
  identityChanges?: CharacterIdentityChange[];
  mergeProposals?: Array<{ fromId: string; toId: string; name: string }>;
  legacyReview?: { characterIds: string[]; episodeIds: string[] };
}

export interface EpisodeContext {
  seriesId: string;
  seriesName: string;
  episodeId: string;
  episodeNumber: string | null;
  episodeTitle: string | null;
  fileName: string;
}

export interface AnalyzeEpisodeRequest {
  context: EpisodeContext;
  lines: EpisodeDialogueLine[];
  previousIdentityAnalysisHash?: string;
  /** Missing on legacy requests, which were guaranteed to use German ASS. */
  subtitleLanguage?: string | undefined;
  /** Compact evidence derived locally from downloaded parallel ASS tracks. */
  subtitleEvidence?: EpisodeSubtitleEvidence | undefined;
  provider?: 'openai' | 'ki-api';
  model: string;
  reasoning: OpenAiReasoningEffort;
  aiEnabled: boolean;
  allowLowQuota: boolean;
  tokenPolicy: OpenAiTokenPolicy;
}

export type EpisodeAnalysisStage = 'character-identification' | 'speaker-assignment';

/** Lightweight progress event for the two sequential local app analysis phases. */
export interface EpisodeAnalysisProgress {
  seriesId: string;
  episodeId: string;
  stage: EpisodeAnalysisStage;
  status: 'started' | 'cache-hit' | 'request-sent' | 'completed' | 'failed';
  atMs: number;
  durationMs?: number;
  message: string;
}

export type TtsPreloadState = 'waiting-analysis' | 'waiting-preload' | 'running' | 'complete' | 'disabled' | 'cancelled' | 'error';

export interface TtsPreloadStatus {
  state: TtsPreloadState;
  completedLines: number;
  totalLines: number;
  error: string | null;
}

export interface OpenAiTokenPolicy {
  dailyLimit: number;
  safetyReserve: number;
}

export interface OpenAiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AnalyzeEpisodeResult {
  analysis: EpisodeSpeakerAnalysis | null;
  registry: CharacterRegistry;
  analysisHash: string;
  fromCache: boolean;
  usage: OpenAiUsage | null;
  phaseUsage: EpisodeAnalysisPhaseUsage;
  phaseCache: EpisodeAnalysisPhaseCache;
  tokenUsage: OpenAiTokenUsage;
  requiresQuotaConfirmation: boolean;
  error: string | null;
  warning?: string | null;
  rawResponseJson?: string | null;
  rawResponses: EpisodeAnalysisRawResponses;
}

export interface EpisodeAnalysisPhaseUsage {
  characterIdentification: OpenAiUsage | null;
  speakerAssignment: OpenAiUsage | null;
  total: OpenAiUsage | null;
}

export interface EpisodeAnalysisPhaseCache {
  characterIdentification: boolean;
  speakerAssignment: boolean;
}

export interface EpisodeAnalysisRawResponses {
  characterIdentification: string | null;
  speakerAssignment: string | null;
}

export interface OpenAiTokenUsage {
  source: 'local';
  utcDate: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  dailyLimit: number;
  safetyReserve: number;
  remainingTokens: number;
  percentageUsed: number;
  resetAtUtc: string;
  resetAtLocal: string;
  lastEpisodeTokens: number | null;
}

export interface PreparedLineAudio {
  lineId: string;
  /** Qwen HQ result. Kept separately so Supertonic can progress independently. */
  qwen?: PreparedAudioPayload | null;
  /** Supertonic fallback result. It remains usable while Qwen is still running. */
  supertonic?: PreparedAudioPayload | null;
  /** @deprecated Schema v2 compatibility; migrated when the manifest is loaded. */
  audio?: PreparedAudioPayload;
}

export interface EpisodeAudioManifest {
  schemaVersion: number;
  seriesId: string;
  episodeId: string;
  analysisHash: string;
  lines: PreparedLineAudio[];
  updatedAt: string;
}

export interface EpisodePreparationStatus {
  state: 'idle' | 'queued' | 'analyzing' | 'preparing-voices' | 'rendering' | 'ready' | 'error';
  subtitleLines: number;
  charactersTotal: number;
  voicesPrepared: number;
  renderedLines: number;
  supertonicRenderedLines?: number;
  qwenPreload: TtsPreloadStatus;
  supertonicPreload: TtsPreloadStatus;
  analysisStage?: EpisodeAnalysisStage | undefined;
  analysisStartedAtMs?: number | undefined;
  analysisPhaseStartedAtMs?: number | undefined;
  renderableLines: number;
  preparedThroughMs: number;
  totalDurationMs: number;
  progress: number;
  analysisFromCache: boolean;
  model: string;
  usage: OpenAiUsage | null;
  phaseUsage: EpisodeAnalysisPhaseUsage;
  phaseCache: EpisodeAnalysisPhaseCache;
  tokenUsage: OpenAiTokenUsage | null;
  quotaConfirmationRequired: boolean;
  animeTitle: string | null;
  episodeLabel: string | null;
  message: string;
}

export interface QwenSettings {
  enabled: boolean;
  voiceDesignModel: string;
  voiceCloneModel: string;
  modelRevision: string | null;
  device: 'auto' | 'cuda' | 'cpu';
  dtype: 'auto' | 'float16' | 'float32' | 'bfloat16';
  cpuOffload: boolean;
}

export interface PrepareVoicePayload {
  seriesId: string;
  character: CharacterAnalysis;
  qwen: QwenSettings;
  /** Global profile tempo expressed through the VoiceDesign reference only. */
  referenceSpeed: number;
}

export interface PrerenderLinePayload {
  seriesId: string;
  text: string;
  language: 'German';
  /** Qwen reference identity; separate from speakerId for unknown speakers. */
  qwenVoiceId?: string | undefined;
  speakerId: string | null;
  character: CharacterAnalysis | null;
  performance: LinePerformance;
  qwen: QwenSettings;
  fallbackVoiceId: string;
  supertonicVoiceId: string;
  speed: number;
  /** Global profile tempo used when the Qwen VoiceDesign reference is created. */
  referenceSpeed?: number;
  availableDurationMs: number;
}

export interface PreparedAudioPayload {
  cacheKey: string;
  engine: 'qwen' | 'supertonic' | 'piper';
  voiceId: string;
  /**
   * Persisted with the render result so cached audio remains tied to the
   * analysed character even while another preload is still running. Older
   * manifests deliberately omit this and are resolved through the line map.
   */
  speakerId?: string | null;
  sampleRate: number;
  durationMs: number;
  generationMs: number;
  fromCache: boolean;
  timingWarning: string | null;
  fallbackReason?: string | undefined;
}

export function createEpisodeDialogueLines(
  cues: readonly SubtitleCue[],
  styleSettings: SubtitleStyleFilterSettings
): EpisodeDialogueLine[] {
  return cues.map((cue, cueIndex) => {
    const decision = createSubtitleCueDebugRow(cue, cueIndex, styleSettings);
    return {
      id: `line_${String(cueIndex + 1).padStart(6, '0')}`,
      cueIndex,
      startMs: cue.startMs,
      endMs: cue.endMs,
      style: cue.style,
      name: cue.name ?? null,
      originalText: cue.text,
      text: decision.cleanedText,
      localTypeHint: decision.spoken ? inferLocalType(cue) : inferIgnoredType(cue)
    };
  });
}

function inferLocalType(cue: SubtitleCue): AnalysisLineType {
  const style = cue.style.toLowerCase();
  if (/narrat/.test(style)) return 'narration';
  if (/karaoke|opening|ending|\bop\b|\bed\b|song|lyric/.test(style)) return 'song';
  if (/sign|schild|titel|name|steckbrief/.test(style)) return 'sign';
  return 'dialogue';
}

function inferIgnoredType(cue: SubtitleCue): AnalysisLineType {
  const inferred = inferLocalType(cue);
  return inferred === 'dialogue' ? 'unknown' : inferred;
}
