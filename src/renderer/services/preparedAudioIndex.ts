import type { EpisodeAudioManifest, PreparedAudioPayload } from '@shared/models/episodePreparation';

export interface PreparedAudioUnitRef {
  id: string;
  cueIndex: number;
  lineCount: number;
}

export interface PreparedAudioIndex {
  primaryByCue: Map<number, PreparedAudioPayload>;
  supertonicByCue: Map<number, PreparedAudioPayload>;
  qualityByCue: Map<number, 'high' | 'fallback'>;
  qwenCompletedLines: number;
  supertonicCompletedLines: number;
}

/**
 * Index every individually persisted render unit. Pipeline completion is
 * intentionally irrelevant: a partial manifest is already playable.
 */
export function createPreparedAudioIndex(
  units: readonly PreparedAudioUnitRef[],
  manifest: EpisodeAudioManifest | null
): PreparedAudioIndex {
  const linesById = new Map((manifest?.lines ?? []).map((line) => [line.lineId, line]));
  const primaryByCue = new Map<number, PreparedAudioPayload>();
  const supertonicByCue = new Map<number, PreparedAudioPayload>();
  const qualityByCue = new Map<number, 'high' | 'fallback'>();
  let qwenCompletedLines = 0;
  let supertonicCompletedLines = 0;

  for (const unit of units) {
    const stored = linesById.get(unit.id);
    if (stored?.qwen?.engine === 'qwen') {
      primaryByCue.set(unit.cueIndex, stored.qwen);
      qualityByCue.set(unit.cueIndex, 'high');
      qwenCompletedLines += unit.lineCount;
    }
    if (stored?.supertonic?.engine === 'supertonic') {
      supertonicByCue.set(unit.cueIndex, stored.supertonic);
      supertonicCompletedLines += unit.lineCount;
      if (!stored.qwen) {
        primaryByCue.set(unit.cueIndex, stored.supertonic);
        qualityByCue.set(unit.cueIndex, 'fallback');
      }
    }
  }

  return {
    primaryByCue,
    supertonicByCue,
    qualityByCue,
    qwenCompletedLines,
    supertonicCompletedLines
  };
}
