import { BrowserWindow } from 'electron';
import loopbackCapture, { type LoopbackCapture } from 'loopback-capture';
import WebSocket from 'ws';
import type { ProcessAudioCaptureRequest, ProcessAudioCaptureStatus } from '../shared/ipc/channels';
import { createClientMessage } from '../shared/sidecar/protocol';

const LOOPBACK_SAMPLE_RATE = 48_000;
const LOOPBACK_CHANNELS = 2;

export class AudioCaptureManager {
  private capture: LoopbackCapture | undefined;
  private socket: WebSocket | undefined;
  private status: ProcessAudioCaptureStatus = { running: false };

  constructor(private readonly getMainWindow: () => BrowserWindow | undefined) {}

  getStatus(): ProcessAudioCaptureStatus {
    return { ...this.status };
  }

  async start(request: ProcessAudioCaptureRequest): Promise<ProcessAudioCaptureStatus> {
    this.stop();

    if (process.platform !== 'win32') {
      this.status = {
        running: false,
        sourceId: request.source.id,
        error: 'WASAPI-Loopback ist nur unter Windows 10/11 x64 verfügbar.'
      };
      this.emit();
      return this.getStatus();
    }

    try {
      this.socket = await this.connectSidecar(request.sidecarPort);
      this.capture = new loopbackCapture.LoopbackCapture();

      const onChunk = (chunk: Buffer) => {
        this.sendPcmChunk(request.source.id, chunk);
      };

      if (request.source.type === 'process-loopback') {
        if (!request.source.pid) {
          throw new Error('Für Process-Loopback fehlt die PID.');
        }
        this.capture.start(request.source.pid, true, onChunk);
      } else {
        this.capture.startSystemAudio(onChunk);
      }

      this.status = {
        running: true,
        sourceId: request.source.id
      };
    } catch (error) {
      this.status = {
        running: false,
        sourceId: request.source.id,
        error: error instanceof Error ? error.message : String(error)
      };
      this.capture?.stop();
      this.socket?.close();
      this.capture = undefined;
      this.socket = undefined;
    }

    this.emit();
    return this.getStatus();
  }

  stop(): ProcessAudioCaptureStatus {
    this.capture?.stop();
    this.socket?.close();
    this.capture = undefined;
    this.socket = undefined;
    this.status = { running: false };
    this.emit();
    return this.getStatus();
  }

  private connectSidecar(port: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      const timeout = setTimeout(() => {
        socket.close();
        reject(new Error('Audio-Capture konnte den Sidecar-WebSocket nicht erreichen.'));
      }, 5000);

      socket.once('open', () => {
        clearTimeout(timeout);
        resolve(socket);
      });
      socket.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.once('close', () => {
        if (this.socket === socket && this.status.running) {
          this.status = {
            running: false,
            sourceId: this.status.sourceId,
            error: 'Audio-Capture-Verbindung zum Sidecar wurde geschlossen.'
          };
          this.emit();
        }
      });
    });
  }

  private sendPcmChunk(sourceId: string, chunk: Buffer): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const sampleCount = Math.floor(chunk.length / 2);
    const floatSamples = new Float32Array(sampleCount);
    for (let index = 0; index < sampleCount; index += 1) {
      floatSamples[index] = chunk.readInt16LE(index * 2) / 32768;
    }

    const frames = sampleCount / LOOPBACK_CHANNELS;
    const startedAtMs = Date.now() - Math.round((frames * 1000) / LOOPBACK_SAMPLE_RATE);
    const payload = Buffer.from(floatSamples.buffer, floatSamples.byteOffset, floatSamples.byteLength).toString('base64');

    const message = createClientMessage('audio.chunk', {
      sourceId,
      sampleRate: LOOPBACK_SAMPLE_RATE,
      channels: LOOPBACK_CHANNELS,
      startedAtMs,
      samplesBase64: payload
    });
    this.socket.send(JSON.stringify(message));
  }

  private emit(): void {
    this.getMainWindow()?.webContents.send('audio-capture:status', this.getStatus());
  }
}
