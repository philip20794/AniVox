import type { PlayerEventType, PlayerState } from '../models/browserBridge';
import type { SubtitleCue } from '../models/subtitle';

export interface CuePlaybackTrackerOptions {
  rewindToleranceMs: number;
}

const DEFAULT_OPTIONS: CuePlaybackTrackerOptions = {
  rewindToleranceMs: 500
};

export class CuePlaybackTracker {
  private cues: readonly SubtitleCue[] = [];
  private spokenKeys = new Set<string>();
  private lastMediaTimeMs: number | undefined;

  constructor(options: Partial<CuePlaybackTrackerOptions> = {}) {
    this.options = {
      ...DEFAULT_OPTIONS,
      ...options
    };
  }

  private readonly options: CuePlaybackTrackerOptions;

  setCues(cues: readonly SubtitleCue[]): void {
    this.cues = cues;
    this.reset();
  }

  reset(): void {
    this.spokenKeys.clear();
    this.lastMediaTimeMs = undefined;
  }

  observePlayerState(state: PlayerState, event?: PlayerEventType): void {
    const mediaTimeMs = secondsToMilliseconds(state.currentTime);
    const previous = this.lastMediaTimeMs;

    if (event === 'loadedmetadata') {
      this.spokenKeys.clear();
    }

    if (previous !== undefined && mediaTimeMs + this.options.rewindToleranceMs < previous) {
      this.releaseFrom(mediaTimeMs);
    }

    this.lastMediaTimeMs = mediaTimeMs;
  }

  shouldSpeak(cueIndex: number): boolean {
    return !this.spokenKeys.has(this.keyFor(cueIndex));
  }

  markSpoken(cueIndex: number): void {
    this.spokenKeys.add(this.keyFor(cueIndex));
  }

  wasSpoken(cueIndex: number): boolean {
    return this.spokenKeys.has(this.keyFor(cueIndex));
  }

  release(cueIndex: number): void {
    this.spokenKeys.delete(this.keyFor(cueIndex));
  }

  private releaseFrom(mediaTimeMs: number): void {
    for (const key of [...this.spokenKeys]) {
      const cueIndex = Number(key.split(':', 1)[0]);
      const cue = this.cues[cueIndex];
      if (cue && cue.endMs >= mediaTimeMs - this.options.rewindToleranceMs) {
        this.spokenKeys.delete(key);
      }
    }
  }

  private keyFor(cueIndex: number): string {
    const cue = this.cues[cueIndex];
    if (!cue) {
      return `${cueIndex}:missing`;
    }

    return `${cueIndex}:${cue.startMs}:${cue.endMs}`;
  }
}

export function shouldStopTtsForPlayerState(state: PlayerState, event?: PlayerEventType): boolean {
  // Crunchyroll may emit transient `seeking` events while its streaming player
  // adjusts the buffer. Those events are not user pauses and must not interrupt
  // an already synthesized subtitle before it becomes audible.
  return state.paused || event === 'pause' || event === 'seeked';
}

export function secondsToMilliseconds(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1000));
}

export function mediaTimeToWallClockMs(state: PlayerState, receivedAtMs: number, mediaTimeMs: number): number {
  const playbackRate = Number.isFinite(state.playbackRate) && state.playbackRate > 0 ? state.playbackRate : 1;
  const currentMediaMs = secondsToMilliseconds(state.currentTime);
  return Math.round(receivedAtMs - (currentMediaMs - mediaTimeMs) / playbackRate);
}
