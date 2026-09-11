import type { SubtitleCue } from '../models/subtitle';

export function findCueIndexAt(cues: readonly SubtitleCue[], mediaTimeMs: number): number {
  if (!Number.isFinite(mediaTimeMs) || cues.length === 0) {
    return -1;
  }

  let low = 0;
  let high = cues.length - 1;
  let candidate = -1;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const cue = cues[middle];
    if (!cue) {
      break;
    }

    if (cue.startMs <= mediaTimeMs) {
      candidate = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  for (let index = candidate; index >= 0; index -= 1) {
    const cue = cues[index];
    if (!cue) {
      continue;
    }

    if (cue.startMs <= mediaTimeMs && cue.endMs > mediaTimeMs) {
      return index;
    }
  }

  return -1;
}
