import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidecarClient } from '../src/renderer/services/sidecarClient';

type Listener = (event: { data?: unknown }) => void;

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    void url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(value: string): void {
    this.sent.push(value);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close');
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open');
  }

  remoteClose(): void {
    this.readyState = 3;
    this.emit('close');
  }

  message(data: string): void {
    this.emit('message', { data });
  }

  private emit(type: string, event: { data?: unknown } = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function callbacks(onDisconnected: () => void) {
  return {
    onConnected: vi.fn(),
    onReady: vi.fn(),
    onDisconnected,
    onTtsAudio: vi.fn(),
    onTtsPlaybackStatus: vi.fn(),
    onSpeakerDetected: vi.fn(),
    onVoiceClass: vi.fn(),
    onAudioMetrics: vi.fn(),
    onTtsQueueLength: vi.fn(),
    onModelStatus: vi.fn(),
    onError: vi.fn()
  };
}

describe('SidecarClient disconnect recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
  });

  it('settles a pending preload immediately when the sidecar connection drops', async () => {
    vi.stubGlobal('window', {
      setTimeout: (handler: TimerHandler, delay?: number) => Number(setTimeout(handler, delay)),
      clearTimeout: (id: number) => clearTimeout(id)
    });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const disconnected = vi.fn();
    const client = new SidecarClient(8765, callbacks(disconnected));
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    await connecting;

    const pending = client.prerenderSupertonic({
      seriesId: 'series',
      text: 'Hallo',
      language: 'German',
      speakerId: null,
      character: null,
      performance: { emotion: 'neutral', intensity: 0, pace: 'normal', volume: 'normal' },
      qwen: {
        enabled: false,
        voiceDesignModel: 'design',
        voiceCloneModel: 'clone',
        modelRevision: null,
        device: 'cpu',
        dtype: 'float32',
        cpuOffload: false
      },
      fallbackVoiceId: 'de_DE-thorsten-medium',
      supertonicVoiceId: 'M1',
      speed: 1,
      availableDurationMs: 1_000
    });
    expect(socket.sent).toHaveLength(1);

    socket.remoteClose();

    await expect(pending).resolves.toBeUndefined();
    expect(disconnected).toHaveBeenCalledOnce();
    expect(client.connected).toBe(false);
  });

  it('round-trips an automatically sized Qwen preload batch', async () => {
    vi.stubGlobal('window', {
      setTimeout: (handler: TimerHandler, delay?: number) => Number(setTimeout(handler, delay)),
      clearTimeout: (id: number) => clearTimeout(id)
    });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const client = new SidecarClient(8765, callbacks(vi.fn()));
    const connecting = client.connect();
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    await connecting;

    const payload = {
      seriesId: 'series',
      text: 'Hallo',
      language: 'German' as const,
      speakerId: 'speaker_1',
      character: null,
      performance: { emotion: 'neutral' as const, intensity: 0, pace: 'normal' as const, volume: 'normal' as const },
      qwen: {
        enabled: true,
        voiceDesignModel: 'design',
        voiceCloneModel: 'clone',
        modelRevision: null,
        device: 'auto' as const,
        dtype: 'auto' as const,
        cpuOffload: false
      },
      fallbackVoiceId: 'de_DE-thorsten-medium',
      supertonicVoiceId: 'M1',
      speed: 1,
      availableDurationMs: 1_000
    };
    const pending = client.prerenderQwenBatch([payload, { ...payload, text: 'Welt' }]);
    const request = JSON.parse(socket.sent[0]!) as { id: string; type: string; payload: { items: unknown[] } };
    expect(request.type).toBe('tts.prerender-batch');
    expect(request.payload.items).toHaveLength(2);

    socket.message(JSON.stringify({
      version: 1,
      id: request.id,
      type: 'tts.prepared-batch',
      payload: {
        items: [{
          cacheKey: 'key',
          engine: 'qwen',
          voiceId: 'speaker_1',
          sampleRate: 24_000,
          durationMs: 500,
          generationMs: 100,
          fromCache: false,
          timingWarning: null
        }],
        batchSize: 2,
        automatic: true,
        device: 'cuda'
      }
    }));

    await expect(pending).resolves.toMatchObject({ batchSize: 2, automatic: true, device: 'cuda' });
  });
});
