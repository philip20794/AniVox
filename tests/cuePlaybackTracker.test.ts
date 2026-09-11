import { describe, expect, it } from 'vitest';
import type { PlayerState } from '../src/shared/models/browserBridge';
import type { SubtitleCue } from '../src/shared/models/subtitle';
import {
  CuePlaybackTracker,
  mediaTimeToWallClockMs,
  shouldStopTtsForPlayerState
} from '../src/shared/subtitles/cuePlaybackTracker';

const cues: SubtitleCue[] = [
  { startMs: 1000, endMs: 2500, style: 'Default', text: 'eins' },
  { startMs: 10_000, endMs: 12_000, style: 'Default', text: 'zwei' },
  { startMs: 15_000, endMs: 17_000, style: 'Default', text: 'drei' }
];

function playerState(currentTime: number, paused = false): PlayerState {
  return {
    currentTime,
    paused,
    playbackRate: 1,
    duration: 120
  };
}

describe('cue playback tracker', () => {
  it('blocks duplicate speaking for an already spoken cue', () => {
    const tracker = new CuePlaybackTracker();
    tracker.setCues(cues);

    expect(tracker.shouldSpeak(1)).toBe(true);
    tracker.markSpoken(1);
    expect(tracker.shouldSpeak(1)).toBe(false);
  });

  it('allows a cue again after rewinding before its occurrence', () => {
    const tracker = new CuePlaybackTracker({ rewindToleranceMs: 250 });
    tracker.setCues(cues);

    tracker.observePlayerState(playerState(16));
    tracker.markSpoken(2);
    expect(tracker.shouldSpeak(2)).toBe(false);

    tracker.observePlayerState(playerState(14));
    expect(tracker.shouldSpeak(2)).toBe(true);
  });

  it('allows the current cue again when rewinding into it', () => {
    const tracker = new CuePlaybackTracker({ rewindToleranceMs: 250 });
    tracker.setCues(cues);

    tracker.observePlayerState(playerState(11.5));
    tracker.markSpoken(1);
    tracker.observePlayerState(playerState(10.8));

    expect(tracker.shouldSpeak(1)).toBe(true);
  });

  it('keeps prior cues blocked when seeking forward', () => {
    const tracker = new CuePlaybackTracker();
    tracker.setCues(cues);

    tracker.markSpoken(0);
    tracker.observePlayerState(playerState(2));
    tracker.observePlayerState(playerState(16), 'seeked');

    expect(tracker.shouldSpeak(0)).toBe(false);
  });

  it('can release an interrupted cue so resume starts it again', () => {
    const tracker = new CuePlaybackTracker();
    tracker.setCues(cues);
    tracker.markSpoken(0);
    tracker.release(0);
    expect(tracker.shouldSpeak(0)).toBe(true);
  });
});

describe('player sync helpers', () => {
  it('requests TTS stop only on an actual pause', () => {
    expect(shouldStopTtsForPlayerState(playerState(3, true))).toBe(true);
    expect(shouldStopTtsForPlayerState(playerState(3), 'pause')).toBe(true);
    expect(shouldStopTtsForPlayerState(playerState(3), 'seeking')).toBe(false);
    expect(shouldStopTtsForPlayerState(playerState(30), 'seeked')).toBe(true);
    expect(shouldStopTtsForPlayerState(playerState(3), 'play')).toBe(false);
  });

  it('maps media cue time to the local audio wall clock', () => {
    expect(mediaTimeToWallClockMs(playerState(12), 20_000, 10_500)).toBe(18_500);
  });
});
