import { describe, expect, it } from 'vitest';
import type { BrowserBridgeSubtitlePayload, BrowserBridgeSubtitleTrack } from '../src/shared/models/browserBridge';
import { createEpisodeDialogueLines } from '../src/shared/models/episodePreparation';
import { createEpisodeSubtitleEvidence } from '../src/shared/subtitles/analysisEvidence';
import { defaultSubtitleStyleFilterSettings } from '../src/shared/subtitles/styleFilter';

function track(
  language: string,
  url: string,
  cues: BrowserBridgeSubtitleTrack['cues']
): BrowserBridgeSubtitleTrack {
  return {
    language,
    format: 'ass',
    url,
    cues,
    namedCueCount: cues.filter((cue) => Boolean(cue.name)).length,
    assText: '[Events]'
  };
}

function payload(tracks: BrowserBridgeSubtitleTrack[]): BrowserBridgeSubtitlePayload {
  const primary = tracks[0]!;
  return {
    provider: 'Crunchyroll',
    playbackInfo: {
      episodeId: 'episode-1',
      subtitleLanguage: primary.language,
      subtitleFormat: primary.format,
      subtitleUrl: primary.url,
      subtitleTracks: tracks.map(({ language, format, url }) => ({ language, format, url }))
    },
    cues: primary.cues,
    loadedAtMs: 1,
    assText: primary.assText,
    subtitleTracks: tracks
  };
}

describe('multilingual subtitle analysis evidence', () => {
  it('combines explicit ASS names from different languages on the matching primary line', () => {
    const de = track('de-DE', 'https://cdn/de.ass', [
      { startMs: 1_000, endMs: 2_000, style: 'Default', text: 'Hallo.' }
    ]);
    const en = track('en-US', 'https://cdn/en.ass', [
      { startMs: 1_020, endMs: 2_020, style: 'Default', name: 'Straw Hat', text: 'Hello.' }
    ]);
    const it = track('it-IT', 'https://cdn/it.ass', [
      { startMs: 1_000, endMs: 2_000, style: 'Default', name: 'Cappello di Paglia', text: 'Ciao.' }
    ]);
    const source = payload([de, en, it]);
    const lines = createEpisodeDialogueLines(source.cues, defaultSubtitleStyleFilterSettings);

    expect(createEpisodeSubtitleEvidence(source, lines)).toEqual({
      mode: 'speaker-names',
      availableLanguages: ['de-de', 'en-us', 'it-it'],
      speakerNameHints: [{
        startMs: 1_000,
        endMs: 2_020,
        lineIds: ['line_000001'],
        names: [
          { language: 'en-us', name: 'Straw Hat' },
          { language: 'it-it', name: 'Cappello di Paglia' }
        ]
      }]
    });
  });

  it('uses aligned English text only when parallel tracks contain no names', () => {
    const de = track('de-DE', 'https://cdn/de.ass', [
      { startMs: 1_000, endMs: 2_000, style: 'Default', text: 'Du bist es.' }
    ]);
    const en = track('en-US', 'https://cdn/en.ass', [
      { startMs: 1_050, endMs: 2_050, style: 'Default', text: '{\\i1}It is you.{\\i0}' }
    ]);
    const source = payload([de, en]);
    const lines = createEpisodeDialogueLines(source.cues, defaultSubtitleStyleFilterSettings);

    expect(createEpisodeSubtitleEvidence(source, lines)).toMatchObject({
      mode: 'bilingual-context',
      speakerNameHints: [],
      englishTrack: {
        language: 'en-us',
        lines: [{ startMs: 1_050, endMs: 2_050, text: 'It is you.' }]
      }
    });
  });

  it('keeps the legacy analysis input when only one language is available', () => {
    const de = track('de-DE', 'https://cdn/de.ass', [
      { startMs: 1_000, endMs: 2_000, style: 'Default', name: 'Nami', text: 'Hallo.' }
    ]);
    const source = payload([de]);
    const lines = createEpisodeDialogueLines(source.cues, defaultSubtitleStyleFilterSettings);
    expect(createEpisodeSubtitleEvidence(source, lines)).toBeUndefined();
  });
});
