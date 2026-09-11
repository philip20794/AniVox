import type { BrowserWindow } from 'electron';
import type { IncomingMessage } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import type {
  BrowserBridgePlayerStatePayload,
  BrowserBridgeRoutePayload,
  BrowserBridgeSnapshot,
  BrowserBridgeStatus,
  BrowserBridgeSubtitlePayload,
  BrowserBridgeSubtitleTrack,
  CrunchyrollPlaybackInfo,
  CrunchyrollSubtitleTrackSource,
  PlayerEventType,
  PlayerState
} from '../shared/models/browserBridge';
import { BROWSER_BRIDGE_HOST, BROWSER_BRIDGE_PORT } from '../shared/models/browserBridge';
import type { IpcEventChannel, IpcEventMap } from '../shared/ipc/channels';
import { hasExplicitAssSpeakerName, parseAss } from '../shared/subtitles/assParser';

type ExtensionMessage =
  | {
      type: 'hello';
      payload?: Record<string, unknown>;
    }
  | {
      type: 'crunchyroll.playback-info';
      payload: unknown;
    }
  | {
      type: 'crunchyroll.route-info';
      payload: unknown;
    }
  | {
      type: 'player.state';
      payload: unknown;
      event?: unknown;
    };

export class BrowserBridgeServer {
  private server: WebSocketServer | undefined;
  private clients = new Set<WebSocket>();
  private port: number;
  private status: BrowserBridgeStatus = {
    connected: false,
    port: BROWSER_BRIDGE_PORT
  };
  private lastSubtitles: BrowserBridgeSubtitlePayload | undefined;
  private lastPlayerState: BrowserBridgePlayerStatePayload | undefined;
  private lastRoute: BrowserBridgeRoutePayload | undefined;
  private lastSubtitleKey = '';
  private loadSequence = 0;
  private activePlayerEpisodeId: string | undefined;

  constructor(
    private readonly getMainWindow: () => BrowserWindow | undefined,
    port = BROWSER_BRIDGE_PORT,
    private readonly persistSubtitles?: (payload: BrowserBridgeSubtitlePayload) => Promise<void>
  ) {
    this.port = port;
    this.status = {
      connected: false,
      port: this.port
    };
  }

  async start(): Promise<BrowserBridgeStatus> {
    if (this.server) {
      return this.getStatus();
    }

    await new Promise<void>((resolve) => {
      const server = new WebSocketServer({
        host: BROWSER_BRIDGE_HOST,
        port: this.port
      });

      this.server = server;
      server.once('listening', () => {
        this.port = actualPortFrom(server) ?? this.port;
        this.status = {
          connected: this.clients.size > 0,
          port: this.port
        };
        this.emitStatus();
        resolve();
      });
      server.once('error', (error) => {
        this.status = {
          connected: false,
          port: this.port,
          lastError: error instanceof Error ? error.message : String(error)
        };
        this.server = undefined;
        this.emitStatus();
        resolve();
      });
      server.on('connection', (socket, request) => {
        this.handleConnection(socket, request);
      });
    });

    return this.getStatus();
  }

  stop(): void {
    this.loadSequence += 1;
    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();
    this.server?.close();
    this.server = undefined;
    this.status = {
      connected: false,
      port: this.port
    };
    this.emitStatus();
  }

  getStatus(): BrowserBridgeStatus {
    return {
      ...this.status,
      connected: this.clients.size > 0
    };
  }

  getSnapshot(): BrowserBridgeSnapshot {
    const snapshot: BrowserBridgeSnapshot = {
      status: this.getStatus()
    };
    if (this.lastSubtitles) {
      snapshot.subtitles = this.lastSubtitles;
    }
    if (this.lastRoute) {
      snapshot.route = this.lastRoute;
    }
    if (this.lastPlayerState) {
      snapshot.playerState = this.lastPlayerState;
    }
    return snapshot;
  }

  private handleConnection(socket: WebSocket, request: IncomingMessage): void {
    if (!isAllowedOrigin(request.headers.origin)) {
      socket.close(1008, 'Origin not allowed');
      return;
    }

    this.clients.add(socket);
    this.status = {
      ...this.status,
      connected: true,
      provider: 'Crunchyroll'
    };
    this.emitStatus();
    socket.send(JSON.stringify({ type: 'anivox.status', payload: this.getStatus() }));

    socket.on('message', (raw) => {
      this.handleRawMessage(raw);
    });
    socket.on('close', () => {
      this.clients.delete(socket);
      this.status = {
        ...this.status,
        connected: this.clients.size > 0
      };
      this.emitStatus();
    });
  }

  private handleRawMessage(raw: WebSocket.RawData): void {
    const message = parseExtensionMessage(raw);
    if (!message) {
      return;
    }

    if (message.type === 'hello') {
      return;
    }

    if (message.type === 'crunchyroll.route-info') {
      const route = sanitizeRouteInfo(message.payload);
      if (!route) return;
      this.lastRoute = route;
      this.activePlayerEpisodeId = route.episodeId;
      const loadedEpisodeId = this.lastSubtitles?.playbackInfo.episodeId ?? this.lastSubtitles?.playbackInfo.assetId;
      if (loadedEpisodeId && loadedEpisodeId !== route.episodeId) {
        this.loadSequence += 1;
        this.lastSubtitleKey = '';
        this.lastSubtitles = undefined;
      }
      this.emit('browser-bridge:route', route);
      return;
    }

    if (message.type === 'player.state') {
      const playerState = sanitizePlayerState(message.payload);
      const event = sanitizePlayerEvent(message.event);
      if (!playerState) {
        return;
      }

      const playerEpisodeId = isRecord(message.payload) ? readString(message.payload, 'episodeId') : undefined;
      if (playerEpisodeId) {
        this.activePlayerEpisodeId = playerEpisodeId;
        const loadedEpisodeId = this.lastSubtitles?.playbackInfo.episodeId ?? this.lastSubtitles?.playbackInfo.assetId;
        if (loadedEpisodeId && loadedEpisodeId !== playerEpisodeId) {
          this.loadSequence += 1;
          this.lastSubtitleKey = '';
          this.lastSubtitles = undefined;
        }
      }
      const payload: BrowserBridgePlayerStatePayload = {
        provider: 'Crunchyroll',
        ...(playerEpisodeId ? { episodeId: playerEpisodeId } : {}),
        playerState,
        receivedAtMs: Date.now(),
        ...(event ? { event } : {})
      };
      this.lastPlayerState = payload;
      this.emit('browser-bridge:player-state', payload);
      return;
    }

    const playbackInfo = sanitizePlaybackInfo(message.payload);
    if (!playbackInfo) {
      return;
    }

    void this.loadCrunchyrollSubtitles(playbackInfo);
  }

  private async loadCrunchyrollSubtitles(playbackInfo: CrunchyrollPlaybackInfo): Promise<void> {
    // Subtitle URLs alone are not an episode identity. During Crunchyroll SPA
    // navigation a delayed metadata event can otherwise merge the new title
    // into the previous episode payload.
    const identity = playbackInfo.episodeId ?? playbackInfo.assetId ?? 'unknown-episode';
    if (this.activePlayerEpisodeId && identity !== 'unknown-episode' && identity !== this.activePlayerEpisodeId) {
      return;
    }
    // Network responses can contain episode metadata from recommendations or
    // from the previous SPA route. The /watch/ route owns the episode identity
    // and its visible metadata; never let response metadata rename that item.
    const route = this.lastRoute?.episodeId === identity ? this.lastRoute : undefined;
    const identifiedPlaybackInfo: CrunchyrollPlaybackInfo = route
      ? {
          ...playbackInfo,
          episodeId: route.episodeId,
          seriesName: route.seriesName,
          ...(route.episodeNumber ? { episodeNumber: route.episodeNumber } : {}),
          ...(route.episodeTitle ? { episodeTitle: route.episodeTitle } : {})
        }
      : playbackInfo;
    const key = `${identity}|${subtitleTrackKey(identifiedPlaybackInfo)}`;
    if (key === this.lastSubtitleKey && this.lastSubtitles) {
      const mergedPlaybackInfo = mergePlaybackInfo(this.lastSubtitles.playbackInfo, identifiedPlaybackInfo);
      if (!samePlaybackInfo(this.lastSubtitles.playbackInfo, mergedPlaybackInfo)) {
        this.lastSubtitles = {
          ...this.lastSubtitles,
          playbackInfo: mergedPlaybackInfo
        };
        try {
          await this.persistSubtitles?.(this.lastSubtitles);
        } catch (error) {
          console.error('[episode-queue] Episoden-Metadaten konnten nicht aktualisiert werden:', error);
        }
      }
      this.emit('browser-bridge:subtitles', this.lastSubtitles);
      return;
    }

    const sequence = (this.loadSequence += 1);
    try {
      if (identifiedPlaybackInfo.subtitleFormat.toLowerCase() !== 'ass') {
        throw new Error(`Nicht unterstuetztes Crunchyroll-Untertitelformat: ${identifiedPlaybackInfo.subtitleFormat}`);
      }

      const subtitleTracks = await downloadSubtitleTracks(identifiedPlaybackInfo);
      const primaryTrack = subtitleTracks.find((track) => track.url === identifiedPlaybackInfo.subtitleUrl);
      if (!primaryTrack) {
        throw new Error('Die primäre Crunchyroll-ASS-Datei konnte nicht geladen werden.');
      }
      if (
        sequence !== this.loadSequence ||
        (this.activePlayerEpisodeId && identity !== 'unknown-episode' && identity !== this.activePlayerEpisodeId)
      ) {
        return;
      }

      const payload: BrowserBridgeSubtitlePayload = {
        provider: 'Crunchyroll',
        playbackInfo: identifiedPlaybackInfo,
        cues: primaryTrack.cues,
        loadedAtMs: Date.now(),
        assText: primaryTrack.assText,
        subtitleTracks
      };
      try {
        await this.persistSubtitles?.(payload);
      } catch (error) {
        console.error('[episode-queue] ASS konnte nicht persistent gespeichert werden:', error);
      }
      this.lastSubtitleKey = key;
      this.lastSubtitles = payload;
      this.status = {
        connected: this.clients.size > 0,
        port: this.port,
        provider: 'Crunchyroll'
      };
      this.emitStatus();
      this.emit('browser-bridge:subtitles', payload);
    } catch (error) {
      this.status = {
        connected: this.clients.size > 0,
        port: this.port,
        provider: 'Crunchyroll',
        lastError: error instanceof Error ? error.message : String(error)
      };
      this.emitStatus();
    }
  }

  private emitStatus(): void {
    this.emit('browser-bridge:status', this.getStatus());
  }

  private emit<T extends IpcEventChannel>(channel: T, payload: IpcEventMap[T]): void {
    const window = this.getMainWindow();
    if (
      !window ||
      (typeof window.isDestroyed === 'function' && window.isDestroyed()) ||
      (typeof window.webContents.isDestroyed === 'function' && window.webContents.isDestroyed())
    ) {
      return;
    }
    window.webContents.send(channel, payload);
  }
}

async function downloadText(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, 15_000);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow'
    });
    if (!response.ok) {
      throw new Error(`ASS-Download fehlgeschlagen: HTTP ${response.status}`);
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function downloadSubtitleTracks(playbackInfo: CrunchyrollPlaybackInfo): Promise<BrowserBridgeSubtitleTrack[]> {
  const sources = uniqueSubtitleSources([
    {
      language: playbackInfo.subtitleLanguage,
      format: playbackInfo.subtitleFormat,
      url: playbackInfo.subtitleUrl
    },
    ...(playbackInfo.subtitleTracks ?? [])
  ]);
  const results = await Promise.allSettled(sources.map(async (source): Promise<BrowserBridgeSubtitleTrack> => {
    const assText = await downloadText(source.url);
    const cues = parseAss(assText);
    return {
      ...source,
      cues,
      namedCueCount: cues.filter(hasExplicitAssSpeakerName).length,
      assText
    };
  }));
  const downloaded = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  if (!downloaded.some((track) => track.url === playbackInfo.subtitleUrl)) {
    const primaryIndex = sources.findIndex((source) => source.url === playbackInfo.subtitleUrl);
    const failure = primaryIndex >= 0 ? results[primaryIndex] : undefined;
    throw failure?.status === 'rejected' ? failure.reason : new Error('Primäre ASS-Datei fehlt.');
  }
  return downloaded;
}

function parseExtensionMessage(raw: WebSocket.RawData): ExtensionMessage | undefined {
  try {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      return undefined;
    }

    if (parsed.type === 'hello') {
      return isRecord(parsed.payload)
        ? {
            type: 'hello',
            payload: parsed.payload
          }
        : {
            type: 'hello'
          };
    }

    if (parsed.type === 'crunchyroll.playback-info') {
      return {
        type: 'crunchyroll.playback-info',
        payload: parsed.payload
      };
    }

    if (parsed.type === 'crunchyroll.route-info') {
      return {
        type: 'crunchyroll.route-info',
        payload: parsed.payload
      };
    }

    if (parsed.type === 'player.state') {
      return {
        type: 'player.state',
        payload: parsed.payload,
        event: parsed.event
      };
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function sanitizePlaybackInfo(value: unknown): CrunchyrollPlaybackInfo | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const subtitleLanguage = readString(value, 'subtitleLanguage');
  const subtitleFormat = readString(value, 'subtitleFormat');
  const subtitleUrl = readString(value, 'subtitleUrl');
  if (!subtitleLanguage || !subtitleFormat || !subtitleUrl || !isAllowedSubtitleUrl(subtitleUrl)) {
    return undefined;
  }

  const episodeId = readString(value, 'episodeId');
  const assetId = readString(value, 'assetId');
  const audioLocale = readString(value, 'audioLocale');
  const seriesName = readString(value, 'seriesName');
  const episodeNumber = readString(value, 'episodeNumber');
  const episodeTitle = readString(value, 'episodeTitle');
  const subtitleTracks = sanitizeSubtitleTracks(value.subtitleTracks);
  return {
    ...(episodeId ? { episodeId } : {}),
    ...(assetId ? { assetId } : {}),
    ...(audioLocale ? { audioLocale } : {}),
    ...(seriesName ? { seriesName } : {}),
    ...(episodeNumber ? { episodeNumber } : {}),
    ...(episodeTitle ? { episodeTitle } : {}),
    subtitleLanguage,
    subtitleFormat,
    subtitleUrl,
    ...(subtitleTracks.length > 0 ? { subtitleTracks } : {})
  };
}

function sanitizeSubtitleTracks(value: unknown): CrunchyrollSubtitleTrackSource[] {
  if (!Array.isArray(value)) return [];
  const tracks = value.flatMap((candidate): CrunchyrollSubtitleTrackSource[] => {
    if (!isRecord(candidate)) return [];
    const language = readString(candidate, 'language');
    const format = readString(candidate, 'format');
    const url = readString(candidate, 'url');
    if (!language || !format || format.toLowerCase() !== 'ass' || !url || !isAllowedSubtitleUrl(url)) return [];
    return [{ language, format: 'ass', url }];
  });
  return uniqueSubtitleSources(tracks);
}

function sanitizePlayerState(value: unknown): PlayerState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const currentTime = readNumber(value, 'currentTime');
  const paused = value.paused;
  const playbackRate = readNumber(value, 'playbackRate');
  const duration = readNumber(value, 'duration');
  if (currentTime === undefined || typeof paused !== 'boolean' || playbackRate === undefined || duration === undefined) {
    return undefined;
  }

  return {
    currentTime,
    paused,
    playbackRate,
    duration
  };
}

function sanitizeRouteInfo(value: unknown): BrowserBridgeRoutePayload | undefined {
  if (!isRecord(value)) return undefined;
  const episodeId = readString(value, 'episodeId');
  const seriesName = readString(value, 'seriesName');
  if (!episodeId || !seriesName) return undefined;
  const episodeNumber = readString(value, 'episodeNumber');
  const episodeTitle = readString(value, 'episodeTitle');
  return {
    provider: 'Crunchyroll',
    episodeId,
    seriesName,
    ...(episodeNumber ? { episodeNumber } : {}),
    ...(episodeTitle ? { episodeTitle } : {}),
    receivedAtMs: Date.now()
  };
}

function sanitizePlayerEvent(value: unknown): PlayerEventType | undefined {
  if (
    value === 'play' ||
    value === 'pause' ||
    value === 'seeking' ||
    value === 'seeked' ||
    value === 'ratechange' ||
    value === 'loadedmetadata' ||
    value === 'timeupdate'
  ) {
    return value;
  }

  return undefined;
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return true;
  }

  try {
    const parsed = new URL(origin);
    if (parsed.protocol === 'chrome-extension:') {
      return true;
    }

    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase().endsWith('crunchyroll.com');
  } catch {
    return false;
  }
}

function isAllowedSubtitleUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === 'https:' &&
      (hostname === 'crunchyrollcdn.com' ||
        hostname.endsWith('.crunchyrollcdn.com') ||
        hostname === 'crunchyroll.com' ||
        hostname.endsWith('.crunchyroll.com'))
    );
  } catch {
    return false;
  }
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function mergePlaybackInfo(
  previous: CrunchyrollPlaybackInfo,
  incoming: CrunchyrollPlaybackInfo
): CrunchyrollPlaybackInfo {
  return {
    ...previous,
    ...incoming,
    ...(incoming.seriesName ? { seriesName: incoming.seriesName } : previous.seriesName ? { seriesName: previous.seriesName } : {}),
    ...(incoming.episodeNumber ? { episodeNumber: incoming.episodeNumber } : previous.episodeNumber ? { episodeNumber: previous.episodeNumber } : {}),
    ...(incoming.episodeTitle ? { episodeTitle: incoming.episodeTitle } : previous.episodeTitle ? { episodeTitle: previous.episodeTitle } : {})
  };
}

function samePlaybackInfo(left: CrunchyrollPlaybackInfo, right: CrunchyrollPlaybackInfo): boolean {
  return left.episodeId === right.episodeId
    && left.assetId === right.assetId
    && left.seriesName === right.seriesName
    && left.episodeNumber === right.episodeNumber
    && left.episodeTitle === right.episodeTitle
    && left.audioLocale === right.audioLocale
    && left.subtitleLanguage === right.subtitleLanguage
    && left.subtitleFormat === right.subtitleFormat
    && left.subtitleUrl === right.subtitleUrl
    && subtitleTrackKey(left) === subtitleTrackKey(right);
}

function uniqueSubtitleSources(sources: readonly CrunchyrollSubtitleTrackSource[]): CrunchyrollSubtitleTrackSource[] {
  const unique = new Map<string, CrunchyrollSubtitleTrackSource>();
  for (const source of sources) {
    const key = `${source.language.trim().toLowerCase()}\n${source.url}`;
    if (!unique.has(key)) unique.set(key, source);
  }
  return [...unique.values()];
}

function subtitleTrackKey(playbackInfo: CrunchyrollPlaybackInfo): string {
  return uniqueSubtitleSources([
    { language: playbackInfo.subtitleLanguage, format: playbackInfo.subtitleFormat, url: playbackInfo.subtitleUrl },
    ...(playbackInfo.subtitleTracks ?? [])
  ])
    .map((track) => `${track.language}|${track.format}|${track.url}`)
    .join(';');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function actualPortFrom(server: WebSocketServer): number | undefined {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : undefined;
}
