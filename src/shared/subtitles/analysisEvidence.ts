import type { BrowserBridgeSubtitlePayload, BrowserBridgeSubtitleTrack } from '../models/browserBridge';
import type {
  EpisodeDialogueLine,
  EpisodeSpeakerNameHint,
  EpisodeSubtitleEvidence
} from '../models/episodePreparation';
import { cleanAssDialogueText, hasExplicitAssSpeakerName } from './assParser';
import { isGermanSubtitleLanguage, normalizeSubtitleLanguage } from './language';

const ALIGNMENT_TOLERANCE_MS = 750;

export function createEpisodeSubtitleEvidence(
  payload: BrowserBridgeSubtitlePayload,
  primaryLines: readonly EpisodeDialogueLine[]
): EpisodeSubtitleEvidence | undefined {
  const tracks = normalizedTracks(payload);
  if (tracks.length <= 1) return undefined;

  const availableLanguages = [...new Set(tracks.map((track) => normalizedLanguage(track.language)))];
  const speakerNameHints = compactNameHints(tracks.flatMap((track) => namedHints(track, primaryLines)));
  if (speakerNameHints.length > 0) {
    return {
      mode: 'speaker-names',
      availableLanguages,
      speakerNameHints
    };
  }

  if (!isGermanSubtitleLanguage(payload.playbackInfo.subtitleLanguage)) return undefined;
  const english = tracks.find((track) => isEnglishSubtitleLanguage(track.language));
  if (!english || sameTrack(english, payload.playbackInfo.subtitleUrl)) return undefined;
  const lines = english.cues
    .map((cue, index) => ({
      id: `en_line_${String(index + 1).padStart(6, '0')}`,
      startMs: cue.startMs,
      endMs: cue.endMs,
      style: cue.style,
      text: cleanAssDialogueText(cue.text)
    }))
    .filter((line) => line.text.length > 0);
  if (lines.length === 0) return undefined;

  return {
    mode: 'bilingual-context',
    availableLanguages,
    speakerNameHints: [],
    englishTrack: {
      language: normalizedLanguage(english.language),
      lines
    }
  };
}

function normalizedTracks(payload: BrowserBridgeSubtitlePayload): BrowserBridgeSubtitleTrack[] {
  const tracks = payload.subtitleTracks?.length
    ? payload.subtitleTracks
    : [{
        language: payload.playbackInfo.subtitleLanguage,
        format: payload.playbackInfo.subtitleFormat,
        url: payload.playbackInfo.subtitleUrl,
        cues: payload.cues,
        namedCueCount: payload.cues.filter(hasExplicitAssSpeakerName).length,
        ...(payload.assText ? { assText: payload.assText } : {})
      }];
  const unique = new Map<string, BrowserBridgeSubtitleTrack>();
  for (const track of tracks) {
    const key = `${normalizedLanguage(track.language)}\n${track.url}`;
    if (!unique.has(key)) unique.set(key, track);
  }
  return [...unique.values()];
}

function namedHints(
  track: BrowserBridgeSubtitleTrack,
  primaryLines: readonly EpisodeDialogueLine[]
): EpisodeSpeakerNameHint[] {
  return track.cues.flatMap((cue) => {
    if (!hasExplicitAssSpeakerName(cue)) return [];
    const name = cue.name?.trim();
    if (!name) return [];
    const overlapping = primaryLines.filter((line) => overlapMs(line, cue) > 0);
    const nearest = overlapping.length > 0
      ? overlapping
      : primaryLines
          .filter((line) => Math.abs(line.startMs - cue.startMs) <= ALIGNMENT_TOLERANCE_MS)
          .sort((left, right) => Math.abs(left.startMs - cue.startMs) - Math.abs(right.startMs - cue.startMs))
          .slice(0, 1);
    return [{
      startMs: cue.startMs,
      endMs: cue.endMs,
      lineIds: nearest.map((line) => line.id),
      names: [{ language: normalizedLanguage(track.language), name }]
    }];
  });
}

function compactNameHints(hints: readonly EpisodeSpeakerNameHint[]): EpisodeSpeakerNameHint[] {
  const grouped = new Map<string, EpisodeSpeakerNameHint>();
  for (const hint of hints) {
    const key = hint.lineIds.length > 0
      ? `lines:${hint.lineIds.join(',')}`
      : `time:${hint.startMs}:${hint.endMs}`;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, { ...hint, lineIds: [...hint.lineIds], names: [...hint.names] });
      continue;
    }
    current.startMs = Math.min(current.startMs, hint.startMs);
    current.endMs = Math.max(current.endMs, hint.endMs);
    for (const named of hint.names) {
      if (!current.names.some((candidate) => candidate.language === named.language && candidate.name === named.name)) {
        current.names.push(named);
      }
    }
  }
  return [...grouped.values()].sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
}

function overlapMs(
  left: Pick<EpisodeDialogueLine, 'startMs' | 'endMs'>,
  right: { startMs: number; endMs: number }
): number {
  return Math.max(0, Math.min(left.endMs, right.endMs) - Math.max(left.startMs, right.startMs));
}

function isEnglishSubtitleLanguage(language: string): boolean {
  const normalized = normalizeSubtitleLanguage(language);
  return normalized === 'en' || normalized?.startsWith('en-') === true || normalized === 'eng';
}

function sameTrack(track: BrowserBridgeSubtitleTrack, primaryUrl: string): boolean {
  return track.url === primaryUrl;
}

function normalizedLanguage(language: string): string {
  const normalized = normalizeSubtitleLanguage(language) ?? language.trim().toLowerCase();
  return normalized || 'unknown';
}
