import { describe, expect, it } from 'vitest';
import type { EpisodeAudioManifest, PreparedAudioPayload } from '../src/shared/models/episodePreparation';
import { createPreparedAudioIndex } from '../src/renderer/services/preparedAudioIndex';

function audio(cacheKey: string, engine: 'qwen' | 'supertonic'): PreparedAudioPayload {
  return {
    cacheKey,
    engine,
    voiceId: `${engine}-voice`,
    sampleRate: 24_000,
    durationMs: 800,
    generationMs: 10,
    fromCache: true,
    timingWarning: null
  };
}

function manifest(lines: EpisodeAudioManifest['lines']): EpisodeAudioManifest {
  return {
    schemaVersion: 2,
    seriesId: 'series',
    episodeId: 'episode',
    analysisHash: 'a'.repeat(64),
    lines,
    updatedAt: new Date(0).toISOString()
  };
}

describe('prepared audio index', () => {
  const units = [
    { id: 'line_1', cueIndex: 0, lineCount: 1 },
    { id: 'line_2', cueIndex: 1, lineCount: 2 },
    { id: 'line_3', cueIndex: 3, lineCount: 1 }
  ];

  it('exposes every persisted segment from an incomplete manifest', () => {
    const supertonic = audio('1'.repeat(64), 'supertonic');
    const qwen = audio('2'.repeat(64), 'qwen');
    const indexed = createPreparedAudioIndex(units, manifest([
      { lineId: 'line_2', qwen: null, supertonic },
      { lineId: 'line_3', qwen, supertonic: null }
    ]));

    expect(indexed.primaryByCue.has(0)).toBe(false);
    expect(indexed.primaryByCue.get(1)).toBe(supertonic);
    expect(indexed.primaryByCue.get(3)).toBe(qwen);
    expect(indexed.qwenCompletedLines).toBe(1);
    expect(indexed.supertonicCompletedLines).toBe(2);
  });

  it('makes a newly committed segment visible without requiring full completion', () => {
    const first = createPreparedAudioIndex(units, manifest([]));
    expect(first.primaryByCue.has(0)).toBe(false);

    const newlyFinished = audio('3'.repeat(64), 'supertonic');
    const refreshed = createPreparedAudioIndex(units, manifest([
      { lineId: 'line_1', qwen: null, supertonic: newlyFinished }
    ]));
    expect(refreshed.primaryByCue.get(0)).toBe(newlyFinished);
    expect(refreshed.supertonicCompletedLines).toBe(1);
  });

  it('prefers Qwen for one segment while retaining its Supertonic fallback', () => {
    const qwen = audio('4'.repeat(64), 'qwen');
    const supertonic = audio('5'.repeat(64), 'supertonic');
    const indexed = createPreparedAudioIndex(units, manifest([
      { lineId: 'line_1', qwen, supertonic }
    ]));

    expect(indexed.primaryByCue.get(0)).toBe(qwen);
    expect(indexed.supertonicByCue.get(0)).toBe(supertonic);
    expect(indexed.qualityByCue.get(0)).toBe('high');
  });
});
