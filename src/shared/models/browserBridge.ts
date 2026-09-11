import type { SubtitleCue } from './subtitle';

export const BROWSER_BRIDGE_PROTOCOL_VERSION = 1;
export const BROWSER_BRIDGE_HOST = '127.0.0.1';
export const BROWSER_BRIDGE_PORT = 17873;

export interface CrunchyrollSubtitleTrackSource {
  language: string;
  format: string;
  url: string;
}

export interface BrowserBridgeSubtitleTrack extends CrunchyrollSubtitleTrackSource {
  cues: SubtitleCue[];
  namedCueCount: number;
  assText?: string | undefined;
}

export interface CrunchyrollPlaybackInfo {
  episodeId?: string | undefined;
  assetId?: string | undefined;
  seriesName?: string | undefined;
  episodeNumber?: string | undefined;
  episodeTitle?: string | undefined;
  audioLocale?: string | undefined;
  subtitleLanguage: string;
  subtitleFormat: string;
  subtitleUrl: string;
  /** Every ASS track exposed by the playback response; the primary track remains in the fields above. */
  subtitleTracks?: CrunchyrollSubtitleTrackSource[] | undefined;
}

export type PlayerEventType = 'play' | 'pause' | 'seeking' | 'seeked' | 'ratechange' | 'loadedmetadata' | 'timeupdate';

export interface PlayerState {
  currentTime: number;
  paused: boolean;
  playbackRate: number;
  duration: number;
}

export interface BrowserBridgeStatus {
  connected: boolean;
  port: number;
  provider?: 'Crunchyroll' | undefined;
  lastError?: string | undefined;
}

export interface BrowserBridgeSubtitlePayload {
  provider: 'Crunchyroll';
  playbackInfo: CrunchyrollPlaybackInfo;
  cues: SubtitleCue[];
  loadedAtMs: number;
  assText?: string | undefined;
  /** Downloaded parallel tracks, including the primary track. Missing on legacy queue entries. */
  subtitleTracks?: BrowserBridgeSubtitleTrack[] | undefined;
}

export interface BrowserBridgePlayerStatePayload {
  provider: 'Crunchyroll';
  episodeId?: string | undefined;
  playerState: PlayerState;
  receivedAtMs: number;
  event?: PlayerEventType | undefined;
}

export interface BrowserBridgeRoutePayload {
  provider: 'Crunchyroll';
  episodeId: string;
  seriesName: string;
  episodeNumber?: string | undefined;
  episodeTitle?: string | undefined;
  receivedAtMs: number;
}

export interface BrowserBridgeSnapshot {
  status: BrowserBridgeStatus;
  route?: BrowserBridgeRoutePayload | undefined;
  subtitles?: BrowserBridgeSubtitlePayload | undefined;
  playerState?: BrowserBridgePlayerStatePayload | undefined;
}
