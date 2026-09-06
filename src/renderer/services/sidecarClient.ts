import type {
  AudioMetricsPayload,
  ModelStatusPayload,
  ServerMessage,
  SynthesizePayload,
  TtsAudioPayload,
  VoiceClassPayload,
  SpeakerDetectedPayload
} from '@shared/sidecar/protocol';
import { createClientMessage } from '@shared/sidecar/protocol';
import { float32ToBase64 } from '@shared/utils/audio';

interface SidecarClientCallbacks {
  onConnected(): void;
  onDisconnected(): void;
  onTtsAudio(payload: TtsAudioPayload): void;
  onSpeakerDetected(payload: SpeakerDetectedPayload): void;
  onVoiceClass(payload: VoiceClassPayload): void;
  onAudioMetrics(payload: AudioMetricsPayload): void;
  onTtsQueueLength(length: number): void;
  onModelStatus(payload: ModelStatusPayload): void;
  onError(message: string): void;
}

interface PendingTtsRequest {
  resolve(payload: TtsAudioPayload | undefined): void;
  timeout: number;
}

interface CurrentPlayback {
  audio: HTMLAudioElement;
  url: string;
  settle(error?: Error): void;
}

export class SidecarClient {
  private socket: WebSocket | undefined;
  private currentPlayback: CurrentPlayback | undefined;
  private pendingTts = new Map<string, PendingTtsRequest>();
  private speechQueue: SynthesizePayload[] = [];
  private processingSpeech = false;

  constructor(
    public readonly port: number,
    private readonly callbacks: SidecarClientCallbacks
  ) {}

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.port}`);
      this.socket = socket;
      let settled = false;

      const timeout = window.setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        socket.close();
        reject(new Error('Timeout beim Verbinden mit dem Python-Sidecar.'));
      }, 5000);

      socket.addEventListener('open', () => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timeout);
        this.callbacks.onConnected();
        resolve();
      });

      socket.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error('WebSocket-Verbindung zum Sidecar wurde geschlossen.'));
          return;
        }
        this.callbacks.onDisconnected();
      });

      socket.addEventListener('error', () => {
        const message = 'WebSocket-Verbindung zum Sidecar fehlgeschlagen.';
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error(message));
        }
        this.callbacks.onError(message);
      });

      socket.addEventListener('message', (event) => {
        this.handleMessage(event.data);
      });
    });
  }

  close(): void {
    this.socket?.close();
    this.socket = undefined;
    this.stopCurrentAudio();
    this.resolvePendingTts();
    this.speechQueue = [];
    this.processingSpeech = false;
    this.emitQueueLength();
  }

  requestModelStatus(): void {
    this.send(createClientMessage('model.status', {}));
  }

  downloadModel(modelId: string): void {
    this.send(createClientMessage('model.download', { modelId }));
  }

  async synthesize(payload: SynthesizePayload): Promise<TtsAudioPayload | undefined> {
    if (!this.connected) {
      this.callbacks.onError('TTS nicht verfügbar: Sidecar ist nicht verbunden.');
      return undefined;
    }

    if (payload.queueMode === 'interrupt') {
      this.stopCurrentAudio();
      this.speechQueue = [];
    } else if (payload.queueMode === 'smart' && this.currentPlayback && Number.isFinite(this.currentPlayback.audio.duration)) {
      const remaining = this.currentPlayback.audio.duration - this.currentPlayback.audio.currentTime;
      if (remaining > 1.1) {
        this.stopCurrentAudio();
        this.speechQueue = [];
        this.emitQueueLength();
      }
    }

    if (this.processingSpeech) {
      if (this.speechQueue.length >= 2) {
        this.speechQueue.shift();
      }
      this.speechQueue.push(payload);
      this.emitQueueLength();
      return undefined;
    }

    this.processingSpeech = true;
    try {
      return await this.synthesizeNow(payload);
    } catch (error) {
      this.callbacks.onError(error instanceof Error ? error.message : String(error));
      return undefined;
    } finally {
      this.processingSpeech = false;
      const next = this.speechQueue.shift();
      this.emitQueueLength();
      if (next) {
        void this.synthesize(next);
      }
    }
  }

  private async synthesizeNow(payload: SynthesizePayload): Promise<TtsAudioPayload | undefined> {
    const message = createClientMessage('tts.synthesize', payload);
    const audio = await new Promise<TtsAudioPayload | undefined>((resolve) => {
      if (message.id) {
        const timeout = window.setTimeout(() => {
          if (message.id) {
            this.pendingTts.delete(message.id);
          }
          this.callbacks.onError('TTS-Synthese hat nicht rechtzeitig geantwortet.');
          resolve(undefined);
        }, 45_000);
        this.pendingTts.set(message.id, { resolve, timeout });
      }
      this.send(message);
    });
    if (!audio) {
      return undefined;
    }
    await this.playAudio(audio);
    return audio;
  }

  stopTts(): void {
    this.stopCurrentAudio();
    this.speechQueue = [];
    this.resolvePendingTts();
    this.emitQueueLength();
    this.send(createClientMessage('tts.stop', {}));
  }

  resetSpeaker(speakerId?: string): void {
    this.send(createClientMessage('speaker.reset', speakerId ? { speakerId } : {}));
  }

  sendAudioChunk(sourceId: string, samples: Float32Array, sampleRate: number, channels: number, startedAtMs: number): void {
    this.send(
      createClientMessage('audio.chunk', {
        sourceId,
        sampleRate,
        channels,
        startedAtMs,
        samplesBase64: float32ToBase64(samples)
      })
    );
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') {
      return;
    }

    let message: ServerMessage;
    try {
      message = JSON.parse(raw) as ServerMessage;
    } catch {
      this.callbacks.onError('Ungültige Nachricht vom Python-Sidecar.');
      return;
    }

    switch (message.type) {
      case 'ready':
      case 'pong':
      case 'tts.stopped':
        return;
      case 'model.status':
      case 'model.progress':
        this.callbacks.onModelStatus(message.payload);
        return;
      case 'speaker.detected':
      case 'speech.segment':
        this.callbacks.onSpeakerDetected(message.payload);
        return;
      case 'voice-class.result':
        this.callbacks.onVoiceClass(message.payload);
        return;
      case 'audio.metrics':
        this.callbacks.onAudioMetrics(message.payload);
        return;
      case 'tts.audio': {
        this.callbacks.onTtsAudio(message.payload);
        const pending = message.id ? this.pendingTts.get(message.id) : undefined;
        if (pending && message.id) {
          window.clearTimeout(pending.timeout);
          this.pendingTts.delete(message.id);
          pending.resolve(message.payload);
        }
        return;
      }
      case 'error':
        if (message.id) {
          const pending = this.pendingTts.get(message.id);
          if (pending) {
            window.clearTimeout(pending.timeout);
            this.pendingTts.delete(message.id);
            pending.resolve(undefined);
          }
        }
        this.callbacks.onError(message.payload.message);
        return;
    }
  }

  private send(message: object): void {
    if (!this.connected || !this.socket) {
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  private async playAudio(payload: TtsAudioPayload): Promise<void> {
    this.stopCurrentAudio();
    const bytes = Uint8Array.from(atob(payload.wavBase64), (char) => char.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.currentPlayback?.audio === audio) {
          this.currentPlayback = undefined;
        }
        URL.revokeObjectURL(url);
        if (error) {
          reject(error);
          return;
        }
        resolve();
      };

      this.currentPlayback = { audio, url, settle };
      audio.addEventListener('ended', () => settle(), { once: true });
      audio.addEventListener('error', () => settle(new Error('TTS-Audio konnte nicht abgespielt werden.')), { once: true });
      void audio.play().catch((error: unknown) => {
        settle(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  private stopCurrentAudio(): void {
    const playback = this.currentPlayback;
    if (!playback) {
      return;
    }

    this.currentPlayback = undefined;
    playback.audio.pause();
    playback.settle();
  }

  private resolvePendingTts(): void {
    for (const pending of this.pendingTts.values()) {
      window.clearTimeout(pending.timeout);
      pending.resolve(undefined);
    }
    this.pendingTts.clear();
  }

  private emitQueueLength(): void {
    this.callbacks.onTtsQueueLength(this.speechQueue.length + (this.processingSpeech ? 1 : 0));
  }
}
