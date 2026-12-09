import type { BrowserWindow } from 'electron';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserBridgePlayerStatePayload, BrowserBridgeRoutePayload, BrowserBridgeSubtitlePayload } from '../src/shared/models/browserBridge';
import { BrowserBridgeServer } from '../src/main/browserBridgeServer';

interface CapturedEvent {
  channel: string;
  payload: unknown;
}

const sampleAss = `
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,Hallo\\NWelt
`;

let server: BrowserBridgeServer | undefined;
let socket: WebSocket | undefined;

afterEach(() => {
  socket?.close();
  socket = undefined;
  server?.stop();
  server = undefined;
  vi.unstubAllGlobals();
});

describe('BrowserBridgeServer', () => {
  it('downloads every advertised ASS track and records explicit speaker names per language', async () => {
    const namedEnglishAss = sampleAss.replace('Default,,0,0,0', 'Default,Luffy,0,0,0').replace('Hallo\\NWelt', 'Hello');
    const fetchMock = vi.fn(async (url: string | URL | Request) =>
      new Response(String(url).includes('en-US') ? namedEnglishAss : sampleAss, { status: 200 })
    );
    vi.stubGlobal('fetch', fetchMock);
    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    const persistSubtitles = vi.fn<(payload: BrowserBridgeSubtitlePayload) => Promise<void>>(async () => undefined);
    server = new BrowserBridgeServer(() => window, 0, persistSubtitles);
    const status = await server.start();
    socket = await openSocket(status.port);

    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'MULTI_TRACK',
        seriesName: 'One Piece',
        subtitleLanguage: 'de-DE',
        subtitleFormat: 'ass',
        subtitleUrl: 'https://static.crunchyrollcdn.com/de-DE.ass',
        subtitleTracks: [
          { language: 'de-DE', format: 'ass', url: 'https://static.crunchyrollcdn.com/de-DE.ass' },
          { language: 'en-US', format: 'ass', url: 'https://static.crunchyrollcdn.com/en-US.ass' }
        ]
      }
    }));

    const subtitles = await waitForEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(subtitles.subtitleTracks).toHaveLength(2);
    expect(subtitles.subtitleTracks?.map((track) => [track.language, track.namedCueCount])).toEqual([
      ['de-DE', 0],
      ['en-US', 1]
    ]);
    expect(subtitles.subtitleTracks?.[1]?.cues[0]?.name).toBe('Luffy');
    expect(persistSubtitles.mock.calls[0]?.[0].subtitleTracks?.[1]?.assText).toBe(namedEnglishAss);
  });

  it('receives playback info, downloads ASS and forwards player state locally', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(sampleAss, {
          status: 200
        })
    );

    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;

    const persistSubtitles = vi.fn(async (payload: BrowserBridgeSubtitlePayload) => {
      void payload;
    });
    server = new BrowserBridgeServer(() => window, 0, persistSubtitles);
    const status = await server.start();
    expect(status.port).toBeGreaterThan(0);

    socket = await openSocket(status.port);
    socket.send(JSON.stringify({
      type: 'crunchyroll.route-info',
      payload: {
        episodeId: 'GK9U3ZVGM',
        seriesName: 'One Piece',
        episodeNumber: '123',
        episodeTitle: 'Ein neuer Morgen'
      }
    }));
    const route = await waitForEvent<BrowserBridgeRoutePayload>(events, 'browser-bridge:route');
    expect(route).toMatchObject({ episodeId: 'GK9U3ZVGM', seriesName: 'One Piece', episodeNumber: '123' });
    socket.send(
      JSON.stringify({
        type: 'crunchyroll.playback-info',
        payload: {
          episodeId: 'GK9U3ZVGM',
          assetId: 'asset-1',
          seriesName: 'One Piece',
          episodeNumber: '123',
          episodeTitle: 'Ein neuer Morgen',
          audioLocale: 'ja-JP',
          subtitleLanguage: 'de-DE',
          subtitleFormat: 'ass',
          subtitleUrl: 'https://static.crunchyrollcdn.com/subtitles/de-DE.ass?token=short'
        }
      })
    );

    const subtitles = await waitForEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles');
    expect(subtitles.playbackInfo.episodeId).toBe('GK9U3ZVGM');
    expect(subtitles.playbackInfo).toMatchObject({ seriesName: 'One Piece', episodeNumber: '123', episodeTitle: 'Ein neuer Morgen' });
    expect(subtitles.assText).toBe(sampleAss);
    expect(persistSubtitles).toHaveBeenCalledOnce();
    expect(persistSubtitles.mock.calls[0]?.[0].assText).toBe(sampleAss);
    expect(subtitles.cues).toEqual([
      {
        startMs: 1000,
        endMs: 2500,
        style: 'Default',
        text: 'Hallo\\NWelt'
      }
    ]);

    socket.send(
      JSON.stringify({
        type: 'player.state',
        event: 'seeked',
        payload: {
          episodeId: 'GK9U3ZVGM',
          currentTime: 1.25,
          paused: false,
          playbackRate: 1,
          duration: 1440
        }
      })
    );

    const playerState = await waitForEvent<BrowserBridgePlayerStatePayload>(events, 'browser-bridge:player-state');
    expect(playerState.event).toBe('seeked');
    expect(playerState.episodeId).toBe('GK9U3ZVGM');
    expect(playerState.playerState.currentTime).toBe(1.25);
    expect(playerState.receivedAtMs).toBeGreaterThan(0);
  });

  it('updates delayed page metadata without downloading the same ASS again', async () => {
    const fetchMock = vi.fn(async () => new Response(sampleAss, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    const persistSubtitles = vi.fn(async () => undefined);
    server = new BrowserBridgeServer(() => window, 0, persistSubtitles);
    const status = await server.start();
    socket = await openSocket(status.port);

    const basePlaybackInfo = {
      episodeId: 'GK9U3ZVGM',
      subtitleLanguage: 'de-DE',
      subtitleFormat: 'ass',
      subtitleUrl: 'https://static.crunchyrollcdn.com/subtitles/de-DE.ass?token=short'
    };
    socket.send(JSON.stringify({ type: 'crunchyroll.playback-info', payload: basePlaybackInfo }));
    await waitForEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles');

    socket.send(
      JSON.stringify({
        type: 'crunchyroll.playback-info',
        payload: {
          ...basePlaybackInfo,
          seriesName: 'One Piece',
          episodeNumber: '962',
          episodeTitle: 'Das Schicksal im Wandel. Ankunft der Whitebeard-Piratenbande!'
        }
      })
    );

    const updated = await waitForMatchingEvent<BrowserBridgeSubtitlePayload>(
      events,
      'browser-bridge:subtitles',
      (payload) => payload.playbackInfo.episodeNumber === '962'
    );
    expect(updated.playbackInfo).toMatchObject({
      seriesName: 'One Piece',
      episodeNumber: '962',
      episodeTitle: 'Das Schicksal im Wandel. Ankunft der Whitebeard-Piratenbande!'
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(persistSubtitles).toHaveBeenCalledTimes(2);
  });

  it('downloads and forwards a non-German ASS fallback without changing its source language', async () => {
    vi.stubGlobal('fetch', async () => new Response(sampleAss, { status: 200 }));
    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    server = new BrowserBridgeServer(() => window, 0);
    const status = await server.start();
    socket = await openSocket(status.port);

    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'FOREIGN_EPISODE',
        seriesName: 'Fallback Series',
        subtitleLanguage: 'en-US',
        subtitleFormat: 'ass',
        subtitleUrl: 'https://static.crunchyrollcdn.com/subtitles/en-US.ass'
      }
    }));

    const subtitles = await waitForEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles');
    expect(subtitles.playbackInfo.subtitleLanguage).toBe('en-US');
    expect(subtitles.cues).toHaveLength(1);
  });

  it('never merges metadata across episode identities even when the subtitle URL is equal', async () => {
    const fetchMock = vi.fn(async () => new Response(sampleAss, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    server = new BrowserBridgeServer(() => window, 0);
    const status = await server.start();
    socket = await openSocket(status.port);
    const subtitleUrl = 'https://static.crunchyrollcdn.com/subtitles/de-DE.ass?token=shared';

    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'EPISODE_A', episodeNumber: '101', episodeTitle: 'Erste Folge',
        subtitleLanguage: 'de-DE', subtitleFormat: 'ass', subtitleUrl
      }
    }));
    await waitForMatchingEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles', (payload) => payload.playbackInfo.episodeId === 'EPISODE_A');
    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'EPISODE_B', episodeNumber: '102', episodeTitle: 'Zweite Folge',
        subtitleLanguage: 'de-DE', subtitleFormat: 'ass', subtitleUrl
      }
    }));
    const second = await waitForMatchingEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles', (payload) => payload.playbackInfo.episodeId === 'EPISODE_B');

    expect(second.playbackInfo).toMatchObject({ episodeId: 'EPISODE_B', episodeNumber: '102', episodeTitle: 'Zweite Folge' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses route-bound metadata when a playback response contains metadata from another episode', async () => {
    vi.stubGlobal('fetch', async () => new Response(sampleAss, { status: 200 }));
    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    const persistSubtitles = vi.fn(async () => undefined);
    server = new BrowserBridgeServer(() => window, 0, persistSubtitles);
    const status = await server.start();
    socket = await openSocket(status.port);

    socket.send(JSON.stringify({
      type: 'crunchyroll.route-info',
      payload: {
        episodeId: 'EPISODE_962',
        seriesName: 'One Piece',
        episodeNumber: '962',
        episodeTitle: 'Die neue Folge'
      }
    }));
    await waitForMatchingEvent<BrowserBridgeRoutePayload>(events, 'browser-bridge:route', (payload) => payload.episodeId === 'EPISODE_962');
    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'EPISODE_962',
        seriesName: 'One Piece',
        episodeNumber: '961',
        episodeTitle: 'Veraltete Metadaten',
        subtitleLanguage: 'de-DE',
        subtitleFormat: 'ass',
        subtitleUrl: 'https://static.crunchyrollcdn.com/episode-962.ass'
      }
    }));

    const subtitles = await waitForMatchingEvent<BrowserBridgeSubtitlePayload>(
      events,
      'browser-bridge:subtitles',
      (payload) => payload.playbackInfo.episodeId === 'EPISODE_962'
    );
    expect(subtitles.playbackInfo).toMatchObject({
      episodeNumber: '962',
      episodeTitle: 'Die neue Folge'
    });
    expect(persistSubtitles).toHaveBeenCalledOnce();
  });

  it('discards an old ASS download when the player has already changed episode', async () => {
    let releaseFirst: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn((url: string | URL | Request) => {
      if (String(url).includes('episode-a')) {
        return new Promise<Response>((resolve) => { releaseFirst = resolve; });
      }
      return Promise.resolve(new Response(sampleAss, { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const events: CapturedEvent[] = [];
    const window = {
      webContents: {
        send(channel: string, payload: unknown) {
          events.push({ channel, payload });
        }
      }
    } as unknown as BrowserWindow;
    server = new BrowserBridgeServer(() => window, 0);
    const status = await server.start();
    socket = await openSocket(status.port);

    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'EPISODE_A', subtitleLanguage: 'de-DE', subtitleFormat: 'ass',
        subtitleUrl: 'https://static.crunchyrollcdn.com/episode-a.ass'
      }
    }));
    const fetchDeadline = Date.now() + 2_000;
    while (fetchMock.mock.calls.length === 0 && Date.now() < fetchDeadline) await new Promise((resolve) => setTimeout(resolve, 10));
    socket.send(JSON.stringify({
      type: 'player.state', event: 'loadedmetadata',
      payload: { episodeId: 'EPISODE_B', currentTime: 0, paused: true, playbackRate: 1, duration: 1400 }
    }));
    await waitForMatchingEvent<BrowserBridgePlayerStatePayload>(events, 'browser-bridge:player-state', (payload) => payload.episodeId === 'EPISODE_B');
    releaseFirst?.(new Response(sampleAss, { status: 200 }));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(events.some((event) =>
      event.channel === 'browser-bridge:subtitles' &&
      (event.payload as BrowserBridgeSubtitlePayload).playbackInfo.episodeId === 'EPISODE_A'
    )).toBe(false);

    socket.send(JSON.stringify({
      type: 'crunchyroll.playback-info',
      payload: {
        episodeId: 'EPISODE_B', subtitleLanguage: 'de-DE', subtitleFormat: 'ass',
        subtitleUrl: 'https://static.crunchyrollcdn.com/episode-b.ass'
      }
    }));
    const current = await waitForMatchingEvent<BrowserBridgeSubtitlePayload>(events, 'browser-bridge:subtitles', (payload) => payload.playbackInfo.episodeId === 'EPISODE_B');
    expect(current.playbackInfo.episodeId).toBe('EPISODE_B');
  });
});

function openSocket(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: {
        Origin: 'https://www.crunchyroll.com'
      }
    });
    client.once('open', () => resolve(client));
    client.once('error', reject);
  });
}

async function waitForEvent<T>(events: readonly CapturedEvent[], channel: string): Promise<T> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const event = events.find((candidate) => candidate.channel === channel);
    if (event) {
      return event.payload as T;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }

  throw new Error(`Event not received: ${channel}`);
}

async function waitForMatchingEvent<T>(
  events: readonly CapturedEvent[],
  channel: string,
  matches: (payload: T) => boolean
): Promise<T> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const event = events.find((candidate) => candidate.channel === channel && matches(candidate.payload as T));
    if (event) {
      return event.payload as T;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }

  throw new Error(`Matching event not received: ${channel}`);
}
