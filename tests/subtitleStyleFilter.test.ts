import { describe, expect, it } from 'vitest';
import type { SubtitleCue } from '../src/shared/models/subtitle';
import { evaluateSubtitleCueStyle, matchesStylePattern } from '../src/shared/subtitles/styleFilter';

function cue(style: string, text = 'Hallo'): SubtitleCue {
  return {
    startMs: 0,
    endMs: 1000,
    style,
    text
  };
}

describe('subtitle style filter', () => {
  it('matches style names case-insensitively with wildcards', () => {
    expect(matchesStylePattern('Flashback - Internal', 'flashback - internal')).toBe(true);
    expect(matchesStylePattern('OP_Schild2', 'OP_*')).toBe(true);
    expect(matchesStylePattern('Nächste Folge', '*Naechste*')).toBe(true);
  });

  it('speaks obvious dialogue styles by default', () => {
    expect(evaluateSubtitleCueStyle(cue('Default')).spoken).toBe(true);
    expect(evaluateSubtitleCueStyle(cue('Internal')).spoken).toBe(true);
    expect(evaluateSubtitleCueStyle(cue('Flashback - Internal')).spoken).toBe(true);
    expect(evaluateSubtitleCueStyle(cue('Narrator')).spoken).toBe(true);
    expect(evaluateSubtitleCueStyle(cue('BottomCenter')).spoken).toBe(true);
    expect(evaluateSubtitleCueStyle(cue('TopCenter')).spoken).toBe(true);
  });

  it('ignores obvious screen text styles by default', () => {
    expect(evaluateSubtitleCueStyle(cue('OP_Schild')).spoken).toBe(false);
    expect(evaluateSubtitleCueStyle(cue('Namen_G')).spoken).toBe(false);
    expect(evaluateSubtitleCueStyle(cue('Steckbrief')).spoken).toBe(false);
    expect(evaluateSubtitleCueStyle(cue('Opening')).spoken).toBe(false);
  });

  it('uses caller supplied style settings', () => {
    const decision = evaluateSubtitleCueStyle(cue('CustomSign'), {
      spokenStylePatterns: ['CustomSign'],
      ignoredStylePatterns: []
    });

    expect(decision.spoken).toBe(true);
  });
});
