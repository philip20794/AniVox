import { describe, expect, it } from 'vitest';
import type { SubtitleCue } from '../src/shared/models/subtitle';
import { findCueIndexAt } from '../src/shared/subtitles/cueSearch';

const cues: SubtitleCue[] = [
  { startMs: 1000, endMs: 2500, style: 'Default', text: 'eins' },
  { startMs: 3000, endMs: 4500, style: 'Default', text: 'zwei' },
  { startMs: 4000, endMs: 6000, style: 'Default', text: 'ueberlappt' }
];

describe('subtitle cue search', () => {
  it('finds the active cue by media time with binary search boundary', () => {
    expect(findCueIndexAt(cues, 999)).toBe(-1);
    expect(findCueIndexAt(cues, 1000)).toBe(0);
    expect(findCueIndexAt(cues, 2499)).toBe(0);
    expect(findCueIndexAt(cues, 2500)).toBe(-1);
    expect(findCueIndexAt(cues, 3500)).toBe(1);
  });

  it('prefers the latest started active cue for overlaps', () => {
    expect(findCueIndexAt(cues, 4200)).toBe(2);
  });
});
