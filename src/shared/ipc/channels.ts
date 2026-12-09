import type { AppSettings, AudioSource, CaptureRegion, DisplayInfo, VideoSource } from '../models/profile';
import type {
  BrowserBridgePlayerStatePayload,
  BrowserBridgeRoutePayload,
  BrowserBridgeSnapshot,
  BrowserBridgeStatus,
  BrowserBridgeSubtitlePayload
} from '../models/browserBridge';
import type { AnalyzeEpisodeRequest, AnalyzeEpisodeResult, EpisodeAnalysisProgress, OpenAiTokenPolicy, OpenAiTokenUsage, PreparedAudioPayload, QwenSettings } from '../models/episodePreparation';
import type { CharacterAnalysis, CharacterIdentityEdit, CharacterRegistry, EpisodeAudioManifest, EpisodeSpeakerAnalysis } from '../models/episodePreparation';
import type { EnqueueEpisodeRequest, EnqueueEpisodeResult, EpisodePipeline, EpisodePipelineUpdate, EpisodeQueueEntry, EpisodeQueueItem, EpisodeQueueUpdate } from '../models/episodeQueue';

export interface RuntimeStatus {
  active: boolean;
  paused: boolean;
  videoSource?: string | undefined;
  audioSource?: string | undefined;
  ocrReady: boolean;
  audioReady: boolean;
  ttsReady: boolean;
  currentSpeakerId?: string | undefined;
  currentVoiceId?: string | undefined;
  sidecarPort?: number | undefined;
  lastError?: string | undefined;
}

export interface OverlayState {
  visible: boolean;
  editMode: boolean;
  keepFrameVisible: boolean;
  region: CaptureRegion;
}

export interface ProcessAudioCaptureRequest {
  source: AudioSource;
  sidecarPort: number;
}

export interface ProcessAudioCaptureStatus {
  running: boolean;
  sourceId?: string | undefined;
  sourceName?: string | undefined;
  sourceType?: AudioSource['type'] | undefined;
  error?: string | undefined;
}

export interface QwenInstallResult {
  installed: boolean;
  message: string;
  restarted: boolean;
}

export interface QwenInstallRequest {
  device: QwenSettings['device'];
}

export interface IpcInvokeMap {
  'settings:load': {
    args: [];
    result: AppSettings;
  };
  'settings:save': {
    args: [settings: AppSettings];
    result: AppSettings;
  };
  'anime-profile:ensure': {
    args: [seriesName: string, seriesId?: string];
    result: AppSettings;
  };
  'anime-profile:reconcile': {
    args: [anime: Array<{ seriesId: string; seriesName: string }>];
    result: AppSettings;
  };
  'anime-profile:delete': {
    args: [profileId: string];
    result: AppSettings;
  };
  'anime-profile:select': {
    args: [profileId: string];
    result: AppSettings;
  };
  'sources:list-video': {
    args: [];
    result: VideoSource[];
  };
  'sources:list-audio': {
    args: [];
    result: AudioSource[];
  };
  'display:list': {
    args: [];
    result: DisplayInfo[];
  };
  'overlay:show': {
    args: [];
    result: OverlayState;
  };
  'overlay:hide': {
    args: [];
    result: OverlayState;
  };
  'overlay:set-edit-mode': {
    args: [editMode: boolean];
    result: OverlayState;
  };
  'overlay:set-frame-visible': {
    args: [visible: boolean];
    result: OverlayState;
  };
  'overlay:get-state': {
    args: [];
    result: OverlayState;
  };
  'overlay:update-region': {
    args: [region: CaptureRegion];
    result: OverlayState;
  };
  'sidecar:ensure': {
    args: [];
    result: RuntimeStatus;
  };
  'sidecar:stop': {
    args: [];
    result: RuntimeStatus;
  };
  'qwen:install': {
    args: [request: QwenInstallRequest];
    result: QwenInstallResult;
  };
  'audio-capture:start': {
    args: [request: ProcessAudioCaptureRequest];
    result: ProcessAudioCaptureStatus;
  };
  'audio-capture:stop': {
    args: [];
    result: ProcessAudioCaptureStatus;
  };
  'browser-bridge:get-snapshot': {
    args: [];
    result: BrowserBridgeSnapshot;
  };
  'episode:analyze': {
    args: [request: AnalyzeEpisodeRequest];
    result: AnalyzeEpisodeResult;
  };
  'episode:cancel-analysis': {
    args: [seriesId: string, episodeId: string];
    result: void;
  };
  'episode:get-token-usage': {
    args: [policy: OpenAiTokenPolicy];
    result: OpenAiTokenUsage;
  };
  'episode:read-audio': {
    args: [cacheKey: string];
    result: string | null;
  };
  'episode:update-character': {
    args: [seriesId: string, character: CharacterAnalysis];
    result: CharacterRegistry;
  };
  'episode:get-characters': {
    args: [seriesId: string];
    result: CharacterRegistry | null;
  };
  'episode:edit-character-identity': {
    args: [seriesId: string, edit: CharacterIdentityEdit];
    result: CharacterRegistry;
  };
  'episode-queue:reanalyze-identity': {
    args: [id: string];
    result: void;
  };
  'episode:update-line-speaker': {
    args: [seriesId: string, episodeId: string, analysisHash: string, lineId: string, speakerId: string | null];
    result: EpisodeSpeakerAnalysis | null;
  };
  'episode:load-audio-manifest': {
    args: [seriesId: string, episodeId: string, analysisHash: string];
    result: EpisodeAudioManifest | null;
  };
  'episode:save-audio-manifest': {
    args: [manifest: EpisodeAudioManifest];
    result: EpisodeAudioManifest;
  };
  'episode:update-audio-manifest-line': {
    args: [seriesId: string, episodeId: string, analysisHash: string, lineId: string, engine: 'qwen' | 'supertonic', audio: PreparedAudioPayload, queueItemId?: string, jobId?: string];
    result: EpisodeAudioManifest | null;
  };
  'episode:clear-audio-engine': {
    args: [seriesId: string, episodeId: string, analysisHash: string, engine: 'qwen' | 'supertonic'];
    result: EpisodeAudioManifest | null;
  };
  'episode:delete-audio': {
    args: [seriesId: string, episodeId: string, analysisHash: string];
    result: void;
  };
  'episode:delete-data': {
    args: [seriesId: string, episodeId: string];
    result: void;
  };
  'episode-queue:list': {
    args: [];
    result: EpisodeQueueItem[];
  };
  'episode-queue:recover': {
    args: [];
    result: EpisodeQueueItem[];
  };
  'episode-queue:enqueue': {
    args: [request: EnqueueEpisodeRequest];
    result: EnqueueEpisodeResult;
  };
  'episode-queue:claim-next': {
    args: [seriesId?: string, episodeId?: string];
    result: EpisodeQueueEntry | null;
  };
  'episode-queue:claim-pipeline': {
    args: [pipeline: EpisodePipeline, jobId: string, seriesId?: string, episodeId?: string];
    result: EpisodeQueueEntry | null;
  };
  'episode-queue:update-pipeline': {
    args: [id: string, pipeline: EpisodePipeline, jobId: string, patch: EpisodePipelineUpdate];
    result: EpisodeQueueItem | null;
  };
  'episode-queue:reset-pipelines': {
    args: [id: string, pipelines: EpisodePipeline[], preserveProgress?: boolean];
    result: EpisodeQueueItem | null;
  };
  'episode-queue:get': {
    args: [id: string];
    result: EpisodeQueueEntry | null;
  };
  'episode-queue:update': {
    args: [id: string, patch: EpisodeQueueUpdate];
    result: EpisodeQueueItem | null;
  };
  'episode-queue:delete': {
    args: [id: string];
    result: boolean;
  };
}

export interface IpcEventMap {
  'runtime:status': RuntimeStatus;
  'overlay:state': OverlayState;
  'hotkey:start-pause': undefined;
  'hotkey:toggle-frame': undefined;
  'hotkey:edit-region': undefined;
  'hotkey:stop-tts': undefined;
  'audio-capture:status': ProcessAudioCaptureStatus;
  'browser-bridge:status': BrowserBridgeStatus;
  'browser-bridge:route': BrowserBridgeRoutePayload;
  'browser-bridge:subtitles': BrowserBridgeSubtitlePayload;
  'browser-bridge:player-state': BrowserBridgePlayerStatePayload;
  'episode:analysis-progress': EpisodeAnalysisProgress;
}

export type IpcInvokeChannel = keyof IpcInvokeMap;
export type IpcEventChannel = keyof IpcEventMap;

export interface ElectronApi {
  invoke<T extends IpcInvokeChannel>(
    channel: T,
    ...args: IpcInvokeMap[T]['args']
  ): Promise<IpcInvokeMap[T]['result']>;
  on<T extends IpcEventChannel>(
    channel: T,
    listener: (payload: IpcEventMap[T]) => void
  ): () => void;
  platform: string;
  versions: {
    node: string;
    chrome: string;
    electron: string;
  };
}
