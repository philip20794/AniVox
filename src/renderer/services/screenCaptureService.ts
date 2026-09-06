import type { AnimeProfile, DisplayInfo, VideoSource } from '@shared/models/profile';
import type { OcrResult } from '@shared/models/subtitle';
import { meanLumaDifference } from './imagePreprocessing';
import type { OcrEngine } from './ocrEngine';
import { regionToPixelCrop } from './screenGeometry';

interface DesktopVideoConstraints extends MediaTrackConstraints {
  mandatory: {
    chromeMediaSource: 'desktop';
    chromeMediaSourceId: string;
    minFrameRate: number;
    maxFrameRate: number;
  };
}

export interface CaptureMetrics {
  captureFps: number;
  ocrRunsPerSecond: number;
  ocrLatencyMs: number;
  changeScore: number;
}

interface ScreenCaptureServiceOptions {
  getProfile(): AnimeProfile;
  getVideoSources(): readonly VideoSource[];
  getDisplays(): readonly DisplayInfo[];
  getOcrEngine(): OcrEngine;
  onOcrResult(result: OcrResult): void;
  onMetrics(metrics: CaptureMetrics): void;
  onError(error: Error): void;
}

export class ScreenCaptureService {
  private stream: MediaStream | undefined;
  private video: HTMLVideoElement | undefined;
  private canvas: HTMLCanvasElement | undefined;
  private timer: number | undefined;
  private running = false;
  private ocrBusy = false;
  private previousFrame: ImageData | undefined;
  private lastOcrAt = 0;
  private captureCounter = 0;
  private ocrCounter = 0;
  private metricsStartedAt = performance.now();
  private metrics: CaptureMetrics = {
    captureFps: 0,
    ocrRunsPerSecond: 0,
    ocrLatencyMs: 0,
    changeScore: 0
  };

  constructor(private readonly options: ScreenCaptureServiceOptions) {}

  async start(): Promise<void> {
    await this.stop();
    const profile = this.options.getProfile();
    const source = this.resolveVideoSource(profile);

    if (!source) {
      throw new Error('Keine Videoquelle ausgewählt.');
    }

    const videoConstraints: DesktopVideoConstraints = {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: source.id,
        minFrameRate: 1,
        maxFrameRate: 15
      }
    };

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints
    });

    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.srcObject = this.stream;
    await this.video.play();

    this.canvas = document.createElement('canvas');
    this.running = true;
    this.schedule();
  }

  async pause(): Promise<void> {
    this.running = false;
    if (this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  async stop(): Promise<void> {
    await this.pause();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    this.video = undefined;
    this.canvas = undefined;
    this.previousFrame = undefined;
    this.ocrBusy = false;
  }

  private schedule(): void {
    if (!this.running) {
      return;
    }

    const checksPerSecond = this.options.getProfile().ocrSettings.checksPerSecond;
    const delay = Math.max(80, Math.round(1000 / checksPerSecond));
    this.timer = window.setTimeout(() => {
      void this.tick();
    }, delay);
  }

  private async tick(): Promise<void> {
    try {
      await this.captureAndMaybeOcr();
    } catch (error) {
      this.options.onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.schedule();
    }
  }

  private async captureAndMaybeOcr(): Promise<void> {
    if (!this.video || !this.canvas || this.video.videoWidth <= 0 || this.video.videoHeight <= 0) {
      return;
    }

    const profile = this.options.getProfile();
    const crop = regionToPixelCrop(profile.captureRegion, this.options.getDisplays(), this.video.videoWidth, this.video.videoHeight);
    this.canvas.width = crop.width;
    this.canvas.height = crop.height;
    const context = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('Canvas-Kontext für Bildschirmaufnahme nicht verfügbar.');
    }

    context.drawImage(this.video, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    const frame = context.getImageData(0, 0, crop.width, crop.height);
    const changeScore = meanLumaDifference(this.previousFrame, frame);
    this.previousFrame = frame;
    this.captureCounter += 1;
    this.metrics.changeScore = changeScore;

    if (!profile.ocrSettings.enabled) {
      this.updateMetrics();
      return;
    }

    if (changeScore < profile.ocrSettings.changeThreshold || this.ocrBusy) {
      this.updateMetrics();
      return;
    }

    const now = Date.now();
    if (now - this.lastOcrAt < Math.max(120, profile.ocrSettings.stabilityWindowMs / 2)) {
      this.updateMetrics();
      return;
    }

    this.lastOcrAt = now;
    this.ocrBusy = true;
    const startedAt = performance.now();
    try {
      const result = await this.options.getOcrEngine().recognize(frame, now);
      this.ocrCounter += 1;
      this.metrics.ocrLatencyMs = performance.now() - startedAt;
      this.options.onOcrResult(result);
    } finally {
      this.ocrBusy = false;
      this.updateMetrics();
    }
  }

  private updateMetrics(): void {
    const elapsed = performance.now() - this.metricsStartedAt;
    if (elapsed < 1000) {
      this.options.onMetrics({ ...this.metrics });
      return;
    }

    this.metrics.captureFps = (this.captureCounter * 1000) / elapsed;
    this.metrics.ocrRunsPerSecond = (this.ocrCounter * 1000) / elapsed;
    this.captureCounter = 0;
    this.ocrCounter = 0;
    this.metricsStartedAt = performance.now();
    this.options.onMetrics({ ...this.metrics });
  }

  private resolveVideoSource(profile: AnimeProfile): VideoSource | undefined {
    const sources = this.options.getVideoSources();
    return sources.find((source) => source.id === profile.videoSource) ?? sources[0];
  }
}
