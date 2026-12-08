import type { BrowserBridgeSubtitlePayload } from './browserBridge';
import type { EpisodePreparationStatus, EpisodeSpeakerAnalysis } from './episodePreparation';

export type EpisodeQueueStatus = 'waiting' | 'processing' | 'ready' | 'error';
export type EpisodePipeline = 'analysis' | 'qwen' | 'supertonic';
export type EpisodePipelineState = 'not_started' | 'in_progress' | 'partial' | 'completed' | 'failed' | 'disabled';

export interface EpisodePipelineStatus {
  state: EpisodePipelineState;
  completedUnits: number;
  totalUnits: number;
  error: string | null;
  /** Ownership token. Only this job may publish further updates. */
  jobId: string | null;
  /** Start of the current uninterrupted worker run, if one is active. */
  startedAt: string | null;
  /** Total active processing time across completed and interrupted worker runs. */
  elapsedMs: number;
  updatedAt: string;
}

export interface EpisodePipelineStatuses {
  analysis: EpisodePipelineStatus;
  qwen: EpisodePipelineStatus;
  supertonic: EpisodePipelineStatus;
}

export interface EpisodeSubtitleTrackSummary {
  language: string;
  format: string;
  cueCount: number;
  namedCueCount: number;
  primary: boolean;
}

export interface EpisodeQueueItem {
  id: string;
  seriesId: string;
  episodeId: string;
  animeName: string;
  episodeNumber: string | null;
  episodeTitle: string | null;
  assFileName: string;
  assHash: string;
  /** Source track identity; optional only for queue files created before this field existed. */
  subtitleLanguage?: string | null;
  subtitleFormat?: string | null;
  /** Hash of parsed cues; ignores harmless ASS header/whitespace changes. */
  subtitleHash?: string | null;
  /** Hash of all downloaded subtitle tracks used as optional AI evidence. */
  subtitleSetHash?: string | null;
  subtitleTracks?: EpisodeSubtitleTrackSummary[];
  status: EpisodeQueueStatus;
  processedSubtitles: number;
  totalSubtitles: number;
  progress: number;
  analysisHash: string | null;
  analysisResponseJson: string | null;
  analysis: EpisodeSpeakerAnalysis | null;
  preparationStatus: EpisodePreparationStatus | null;
  /** Authoritative, independently resumable state of all three pipelines. */
  pipelines: EpisodePipelineStatuses;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  lastProcessedAt: string | null;
}

export interface EnqueueEpisodeRequest {
  seriesId: string;
  episodeId: string;
  animeName: string;
  assFileName: string;
  payload: BrowserBridgeSubtitlePayload;
}

export interface EnqueueEpisodeResult {
  item: EpisodeQueueItem;
  changed: boolean;
  previousAnalysisHash: string | null;
}

export interface EpisodeQueueEntry {
  item: EpisodeQueueItem;
  payload: BrowserBridgeSubtitlePayload;
}

export interface EpisodeQueueUpdate {
  episodeNumber?: string | null;
  episodeTitle?: string | null;
  status?: EpisodeQueueStatus;
  processedSubtitles?: number;
  totalSubtitles?: number;
  progress?: number;
  analysisHash?: string | null;
  analysisResponseJson?: string | null;
  analysis?: EpisodeSpeakerAnalysis | null;
  preparationStatus?: EpisodePreparationStatus | null;
  error?: string | null;
  lastProcessedAt?: string | null;
}

export interface EpisodePipelineUpdate {
  state?: EpisodePipelineState;
  completedUnits?: number;
  totalUnits?: number;
  error?: string | null;
}
