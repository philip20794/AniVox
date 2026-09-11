import type {
  AudioMetricsPayload,
  AudioDuckingConfigPayload,
  ClientMessage,
  IdentifySpeakerWindowPayload,
  ModelStatusPayload,
  QwenPrerenderBatchResult,
  ReadyPayload,
  ServerMessage,
  SynthesizePayload,
  TtsAudioPayload,
  VoiceClassPayload,
  SpeakerDetectedPayload
} from '@shared/sidecar/protocol';
import type { PreparedAudioPayload, PrepareVoicePayload, PrerenderLinePayload } from '@shared/models/episodePreparation';
import type { QwenVoicePreparedPayload } from '@shared/sidecar/protocol';
import { createClientMessage } from '@shared/sidecar/protocol';
import { float32ToBase64 } from '@shared/utils/audio';

interface SidecarClientCallbacks {
  onConnected(): void;
  onReady(payload: ReadyPayload): void;
  onDisconnected(): void;
  onTtsAudio(payload: TtsAudioPayload): void;
  onTtsPlaybackStatus(status: TtsPlaybackStatus): void;
  onSpeakerDetected(payload: SpeakerDetectedPayload): void;
  onVoiceClass(payload: VoiceClassPayload): void;
  onAudioMetrics(payload: AudioMetricsPayload): void;
  onTtsQueueLength(length: number): void;
  onModelStatus(payload: ModelStatusPayload): void;
  onError(message: string): void;
}

export type TtsPlaybackStatus = 'idle' | 'generating' | 'playing' | 'stopped' | 'error';

interface PendingTtsRequest {
  resolve(payload: TtsAudioPayload | undefined): void;
  timeout: number;
}

interface PendingRequest<T> {
  resolve(payload: T | undefined): void;
  timeout: number;
}

interface CurrentPlayback {
  audio: HTMLAudioElement;
  url: string;
  requestId: string;
  voiceId: string;
  startedAtMs?: number | undefined;
  settle(error?: Error): void;
}

export class SidecarClient {
  private socket: WebSocket | undefined;
  private currentPlayback: CurrentPlayback | undefined;
  private pendingTts = new Map<string, PendingTtsRequest>();
  private pendingModelStatus = new Map<string, (payload: ModelStatusPayload | undefined) => void>();
  private pendingSpeakerWindows = new Map<string, (payload: SpeakerDetectedPayload | undefined) => void>();
  private pendingPrepared = new Map<string, PendingRequest<PreparedAudioPayload>>();
  private pendingPreparedBatches = new Map<string, PendingRequest<QwenPrerenderBatchResult>>();
  private pendingVoices = new Map<string, PendingRequest<QwenVoicePreparedPayload>>();
  private pendingVoiceDesignRelease = new Map<string, PendingRequest<{ released: boolean }>>();
  private speechQueue: SynthesizePayload[] = [];
  private processingSpeech = false;
  private playbackTail: Promise<void> = Promise.resolve();
  private playbackGeneration = 0;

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
        if (this.socket === socket) {
          this.socket = undefined;
        }
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error('WebSocket-Verbindung zum Sidecar wurde geschlossen.'));
          return;
        }
        // A remote sidecar exit used to leave preload promises pending for up
        // to ten minutes. Resolve every accepted request immediately so the
        // owning pipeline can persist a resumable state and reconnect.
        this.resolvePendingAfterDisconnect();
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
    this.stopCurrentAudio();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.resolvePendingAfterDisconnect();
  }

  private resolvePendingAfterDisconnect(): void {
    this.resolvePendingTts();
    this.resolvePendingModelStatus();
    this.resolvePendingSpeakerWindows();
    this.resolvePendingRequests(this.pendingPrepared);
    this.resolvePendingRequests(this.pendingPreparedBatches);
    this.resolvePendingRequests(this.pendingVoices);
    this.resolvePendingRequests(this.pendingVoiceDesignRelease);
    this.speechQueue = [];
    this.processingSpeech = false;
    this.emitQueueLength();
  }

  requestModelStatus(): Promise<ModelStatusPayload | undefined> {
    if (!this.connected) {
      return Promise.resolve(undefined);
    }

    const message = createClientMessage('model.status', {});
    return new Promise((resolve) => {
      if (message.id) {
        const timeout = window.setTimeout(() => {
          if (message.id) {
            this.pendingModelStatus.delete(message.id);
          }
          resolve(undefined);
        }, 5000);
        this.pendingModelStatus.set(message.id, (payload) => {
          window.clearTimeout(timeout);
          resolve(payload);
        });
      }
      this.send(message);
    });
  }

  downloadModel(modelId: string): void {
    this.send(createClientMessage('model.download', { modelId }));
  }

  setAudioDucking(config: AudioDuckingConfigPayload): void {
    this.send(createClientMessage('audio.ducking-config', config));
  }

  async synthesize(payload: SynthesizePayload): Promise<TtsAudioPayload | undefined> {
    if (!this.connected) {
      this.callbacks.onTtsPlaybackStatus('error');
      this.callbacks.onError('TTS nicht verfügbar: Sidecar ist nicht verbunden.');
      return undefined;
    }

    // Subtitle speech is FIFO. Only an explicit stop action may interrupt it.

    if (this.processingSpeech) {
      // Never silently discard accepted subtitles. A blocked synthesis used
      // to evict older cues here, while the playback tracker already regarded
      // them as spoken. Explicit interrupt mode still clears the queue above.
      const backlog = this.speechQueue.length + 1;
      // Supertonic can safely catch up a little when dialogue accumulates.
      // Keep the adjustment bounded so voices remain natural.
      const queuedPayload = payload.engine === 'supertonic'
        ? { ...payload, speed: Math.min(1.45, payload.speed + Math.min(0.24, backlog * 0.06)) }
        : payload;
      this.speechQueue.push(queuedPayload);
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

  synthesizeRealtimeSupertonic(payload: Omit<SynthesizePayload, 'engine' | 'priority'>): Promise<TtsAudioPayload | undefined> {
    return this.synthesize({
      ...payload,
      engine: 'supertonic',
      priority: 'realtime',
      runtimeWaitMs: 350,
      realtimeTimeoutMs: 1_000
    });
  }

  async prepareQwenVoice(payload: PrepareVoicePayload): Promise<QwenVoicePreparedPayload | undefined> {
    return this.requestSidecar(createClientMessage('qwen.prepare-voice', payload), this.pendingVoices, 10 * 60_000);
  }

  async releaseQwenVoiceDesign(): Promise<void> {
    await this.requestSidecar(createClientMessage('qwen.release-voice-design', {}), this.pendingVoiceDesignRelease, 60_000);
  }

  async prerender(payload: PrerenderLinePayload): Promise<PreparedAudioPayload | undefined> {
    return this.requestSidecar(createClientMessage('tts.prerender', payload), this.pendingPrepared, 10 * 60_000);
  }

  async prerenderQwenBatch(payloads: PrerenderLinePayload[]): Promise<QwenPrerenderBatchResult | undefined> {
    return this.requestSidecar(
      createClientMessage('tts.prerender-batch', { items: payloads }),
      this.pendingPreparedBatches,
      10 * 60_000
    );
  }

  async prerenderSupertonic(payload: PrerenderLinePayload): Promise<PreparedAudioPayload | undefined> {
    return this.requestSidecar(createClientMessage('tts.prerender-supertonic', payload), this.pendingPrepared, 10 * 60_000);
  }

  async playPreparedAudio(wavBase64: string, prepared: PreparedAudioPayload, requestId: string): Promise<void> {
    await this.enqueueAudio({
      requestId,
      voiceId: prepared.voiceId,
      wavBase64,
      sampleRate: prepared.sampleRate,
      durationMs: prepared.durationMs,
      generationMs: 0,
      engine: prepared.engine
    });
  }

  private requestSidecar<TResult>(
    message: ClientMessage,
    pending: Map<string, PendingRequest<TResult>>,
    timeoutMs: number
  ): Promise<TResult | undefined> {
    if (!this.connected) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      if (!message.id) return resolve(undefined);
      const timeout = window.setTimeout(() => {
        pending.delete(message.id ?? '');
        resolve(undefined);
      }, timeoutMs);
      pending.set(message.id, { resolve, timeout });
      this.send(message);
    });
  }

  private async synthesizeNow(payload: SynthesizePayload): Promise<TtsAudioPayload | undefined> {
    const message = createClientMessage('tts.synthesize', payload);
    this.callbacks.onTtsPlaybackStatus('generating');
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
    await this.enqueueAudio(audio);
    return audio;
  }

  stopTts(): void {
    this.playbackGeneration += 1;
    this.stopCurrentAudio();
    this.speechQueue = [];
    this.resolvePendingTts();
    this.callbacks.onTtsPlaybackStatus('stopped');
    this.emitQueueLength();
    this.send(createClientMessage('tts.stop', {}));
  }

  resetSpeaker(speakerId?: string): void {
    this.send(createClientMessage('speaker.reset', speakerId ? { speakerId } : {}));
  }

  identifySpeakerWindow(
    payload: IdentifySpeakerWindowPayload,
    timeoutMs = 1200
  ): Promise<SpeakerDetectedPayload | undefined> {
    if (!this.connected) {
      return Promise.resolve(undefined);
    }

    const message = createClientMessage('speaker.identify-window', payload);
    return new Promise((resolve) => {
      if (message.id) {
        const timeout = window.setTimeout(() => {
          if (message.id) {
            this.pendingSpeakerWindows.delete(message.id);
          }
          resolve(undefined);
        }, Math.max(1, timeoutMs));
        this.pendingSpeakerWindows.set(message.id, (speakerPayload) => {
          window.clearTimeout(timeout);
          resolve(speakerPayload);
        });
      }
      this.send(message);
    });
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
        this.callbacks.onReady(message.payload);
        return;
      case 'pong':
      case 'tts.stopped':
        return;
      case 'model.status':
      case 'model.progress':
        this.callbacks.onModelStatus(message.payload);
        if (message.type === 'model.status' && message.id) {
          const resolver = this.pendingModelStatus.get(message.id);
          if (resolver) {
            this.pendingModelStatus.delete(message.id);
            resolver(message.payload);
          }
        }
        return;
      case 'speaker.detected':
      case 'speech.segment':
        this.callbacks.onSpeakerDetected(message.payload);
        return;
      case 'speaker.identified': {
        const hasSpeaker = message.payload.speakerId !== 'unknown' && message.payload.embedding && message.payload.embedding.length > 0;
        if (hasSpeaker) {
          this.callbacks.onSpeakerDetected(message.payload);
        }
        const resolver = message.id ? this.pendingSpeakerWindows.get(message.id) : undefined;
        if (resolver && message.id) {
          this.pendingSpeakerWindows.delete(message.id);
          resolver(hasSpeaker ? message.payload : undefined);
        }
        return;
      }
      case 'voice-class.result':
        this.callbacks.onVoiceClass(message.payload);
        return;
      case 'audio.metrics':
        this.callbacks.onAudioMetrics(message.payload);
        return;
      case 'tts.audio': {
        const pending = message.id ? this.pendingTts.get(message.id) : undefined;
        // A stopped or superseded request may still finish in Python. Its audio
        // must neither play nor overwrite the current profile's live TTS state.
        if (!pending || !message.id) return;
        this.callbacks.onTtsAudio(message.payload);
        window.clearTimeout(pending.timeout);
        this.pendingTts.delete(message.id);
        pending.resolve(message.payload);
        return;
      }
      case 'qwen.voice-prepared':
        this.resolveRequest(message.id, message.payload, this.pendingVoices);
        return;
      case 'qwen.voice-design-released':
        this.resolveRequest(message.id, message.payload, this.pendingVoiceDesignRelease);
        return;
      case 'tts.prepared':
      case 'tts.prepared-supertonic':
        this.resolveRequest(message.id, message.payload, this.pendingPrepared);
        return;
      case 'tts.prepared-batch':
        this.resolveRequest(message.id, message.payload, this.pendingPreparedBatches);
        return;
      case 'error': {
        let ttsRequestFailed = false;
        if (message.id) {
          const pending = this.pendingTts.get(message.id);
          if (pending) {
            ttsRequestFailed = true;
            window.clearTimeout(pending.timeout);
            this.pendingTts.delete(message.id);
            pending.resolve(undefined);
          }
          const modelStatusResolver = this.pendingModelStatus.get(message.id);
          if (modelStatusResolver) {
            this.pendingModelStatus.delete(message.id);
            modelStatusResolver(undefined);
          }
          const speakerWindowResolver = this.pendingSpeakerWindows.get(message.id);
          if (speakerWindowResolver) {
            this.pendingSpeakerWindows.delete(message.id);
            speakerWindowResolver(undefined);
          }
          this.resolveRequest(message.id, undefined, this.pendingPrepared);
          this.resolveRequest(message.id, undefined, this.pendingPreparedBatches);
          this.resolveRequest(message.id, undefined, this.pendingVoices);
          this.resolveRequest(message.id, undefined, this.pendingVoiceDesignRelease);
        }
        if (ttsRequestFailed) this.callbacks.onTtsPlaybackStatus('error');
        this.callbacks.onError(message.payload.message);
        return;
      }
    }
  }

  private resolveRequest<T>(id: string | undefined, payload: T | undefined, pending: Map<string, PendingRequest<T>>): void {
    if (!id) return;
    const request = pending.get(id);
    if (!request) return;
    window.clearTimeout(request.timeout);
    pending.delete(id);
    request.resolve(payload);
  }

  private send(message: object): void {
    if (!this.connected || !this.socket) {
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  private async playAudio(payload: TtsAudioPayload): Promise<void> {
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
        const playback = this.currentPlayback?.audio === audio ? this.currentPlayback : undefined;
        if (playback) {
          this.reportTtsPlaybackEnded(playback);
          this.currentPlayback = undefined;
        }
        URL.revokeObjectURL(url);
        if (error) {
          this.callbacks.onTtsPlaybackStatus('error');
          reject(error);
          return;
        }
        this.callbacks.onTtsPlaybackStatus('idle');
        resolve();
      };

      this.currentPlayback = { audio, url, requestId: payload.requestId, voiceId: payload.voiceId, settle };
      audio.addEventListener('ended', () => settle(), { once: true });
      audio.addEventListener('error', () => settle(new Error('TTS-Audio konnte nicht abgespielt werden.')), { once: true });
      void audio
        .play()
        .then(() => {
          if (settled || this.currentPlayback?.audio !== audio) {
            return;
          }
          const startedAtMs = Date.now();
          this.currentPlayback.startedAtMs = startedAtMs;
          this.send(
            createClientMessage('ttsPlaybackStarted', {
              requestId: payload.requestId,
              voiceId: payload.voiceId,
              startedAtMs
            })
          );
          this.callbacks.onTtsPlaybackStatus('playing');
        })
        .catch((error: unknown) => {
          this.callbacks.onTtsPlaybackStatus('error');
          settle(error instanceof Error ? error : new Error(String(error)));
        });
    });
  }

  private enqueueAudio(payload: TtsAudioPayload): Promise<void> {
    const generation = this.playbackGeneration;
    const job = this.playbackTail
      .catch(() => undefined)
      .then(async () => {
        if (generation !== this.playbackGeneration) return;
        await this.playAudio(payload);
      });
    this.playbackTail = job.catch(() => undefined);
    return job;
  }

  private stopCurrentAudio(): void {
    const playback = this.currentPlayback;
    if (!playback) {
      return;
    }

    playback.audio.pause();
    playback.settle();
    if (this.currentPlayback === playback) {
      this.currentPlayback = undefined;
    }
    this.callbacks.onTtsPlaybackStatus('stopped');
  }

  private reportTtsPlaybackEnded(playback: CurrentPlayback): void {
    if (playback.startedAtMs === undefined) {
      return;
    }

    this.send(
      createClientMessage('ttsPlaybackEnded', {
        requestId: playback.requestId,
        voiceId: playback.voiceId,
        startedAtMs: playback.startedAtMs,
        endedAtMs: Date.now()
      })
    );
    playback.startedAtMs = undefined;
  }

  private resolvePendingTts(): void {
    for (const pending of this.pendingTts.values()) {
      window.clearTimeout(pending.timeout);
      pending.resolve(undefined);
    }
    this.pendingTts.clear();
  }

  private resolvePendingRequests<T>(pendingRequests: Map<string, PendingRequest<T>>): void {
    for (const pending of pendingRequests.values()) {
      window.clearTimeout(pending.timeout);
      pending.resolve(undefined);
    }
    pendingRequests.clear();
  }

  private resolvePendingModelStatus(): void {
    for (const resolve of this.pendingModelStatus.values()) {
      resolve(undefined);
    }
    this.pendingModelStatus.clear();
  }

  private resolvePendingSpeakerWindows(): void {
    for (const resolve of this.pendingSpeakerWindows.values()) {
      resolve(undefined);
    }
    this.pendingSpeakerWindows.clear();
  }

  private emitQueueLength(): void {
    this.callbacks.onTtsQueueLength(this.speechQueue.length + (this.processingSpeech ? 1 : 0));
  }
}
